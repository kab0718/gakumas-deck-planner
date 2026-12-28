class KnowledgeController < ActionController::API
  before_action :local_only
  before_action :select_master
  rescue_from ActiveRecord::RecordNotFound, with: -> { head :not_found }
  rescue_from ActiveRecord::RecordInvalid, ActionController::ParameterMissing, with: -> { head :unprocessable_entity }

  def show
    render json: state
  end

  def create
    payload = params.require(:rule).permit(:url, :title, :position, :reason, :modeId, :goal,
      :planId, :slot, :cardId, :minLevel, :direction).to_h
    return head :payload_too_large if payload.to_json.bytesize > 8192
    # Never persist credentials or unrecognized query strings, even in a failed draft.
    payload["url"] = CheckSourceJob.canonical_url(payload["url"]).to_s
    @master.with_lock do
      update = @master.updates.find_or_initialize_by(request_key: params.require(:requestKey))
      if update.new_record?
        update.update!(payload: payload)
        CheckSourceJob.perform_later(update.id)
      end
      render json: update.public_fields, status: :accepted
    end
  end

  def create_source
    raw_url = params.require(:url)
    canonical = CheckSourceJob.canonical_url(raw_url)
    unless canonical
      return render json: { error: "公開HTTPS記事（クエリなし）またはYouTubeのURLを指定してください。" }, status: :unprocessable_entity
    end
    title = params.require(:title).to_s.strip
    goal = params[:goal].presence || "qualifier_stable"
    return render json: { error: "タイトルと対象目標を確認してください。" }, status: :unprocessable_entity if title.empty? || title.length > 120 || !Source::GOALS.include?(goal)

    @master.with_lock do
      source = @master.sources.find_or_initialize_by(canonical_url: canonical)
      source.title = title
      source.goal = goal
      source.kind = Source.kind_for(canonical)
      source.save!
      render json: state, status: :created
    end
  end

  def remove_source
    @master.with_lock do
      source = @master.sources.find(params[:id])
      source.destroy!
      render json: state
    end
  end

  def create_run
    ids = Array(params[:sourceIds]).map(&:to_i).uniq
    if ids.empty? || ids.size > UpdateRun::MAX_SOURCES
      return render json: { error: "1回に選択できる情報源は1〜#{UpdateRun::MAX_SOURCES}件です。" }, status: :unprocessable_entity
    end
    enqueue_run(ids: ids, request_key: params.require(:requestKey), force: ActiveModel::Type::Boolean.new.cast(params[:force]))
  end

  def retry_failed_run
    original = @master.update_runs.find(params[:id])
    failed_ids = Array(original.results).select { |r| r["status"] == "failed" }.map { |r| r["sourceId"].to_i }.uniq
    if failed_ids.empty?
      return render json: { error: "再試行できる失敗項目がありません。" }, status: :unprocessable_entity
    end
    enqueue_run(ids: failed_ids.first(UpdateRun::MAX_SOURCES), request_key: params.require(:requestKey), force: true)
  end

  def retry_update
    update = @master.updates.find(params[:id])
    update.with_lock do
      if update.status == "failed"
        update.update!(status: "queued", problem: nil, error_kind: nil)
        CheckSourceJob.perform_later(update.id)
      end
      render json: update.public_fields, status: :accepted
    end
  end

  def approve
    change do |rules|
      item = @master.updates.lock.find_by!(id: params[:id], status: "pending")
      apply_update(rules, item)
    end
  end

  def approve_batch
    ids = Array(params[:ids]).map(&:to_i).uniq
    return head :unprocessable_entity if ids.empty?
    change do |rules|
      items = @master.updates.lock.where(id: ids, status: "pending").order(:id).to_a
      raise ActiveRecord::RecordNotFound unless items.size == ids.size
      items.reduce(rules) { |acc, item| apply_update(acc, item) }
    end
  end

  def migrate
    source_master = Master.find_by!(revision: params.require(:fromMaster))
    return head :unprocessable_entity if source_master.id == @master.id
    active = source_master.current
    return render json: { error: "移行元に承認済みの攻略情報がありません。" }, status: :unprocessable_entity unless active&.rules&.any?

    req_prefix = params.require(:requestKey).to_s
    return head :unprocessable_entity unless req_prefix.match?(/\A[a-zA-Z0-9_-]{8,50}\z/)

    @master.with_lock do
      active.rules.each_with_index do |rule, idx|
        clean = rule.slice("url", "title", "position", "reason", "modeId", "goal", "planId", "slot", "cardId", "minLevel", "direction")
        clean["url"] = CheckSourceJob.canonical_url(clean["url"]).to_s
        key = "#{req_prefix}-m#{idx}"
        update = @master.updates.find_or_initialize_by(request_key: key)
        next unless update.new_record?
        update.update!(payload: clean)
        CheckSourceJob.perform_later(update.id)
      end
      render json: state, status: :accepted
    end
  end

  def dismiss
    @master.with_lock do
      item = @master.updates.lock.find_by!(id: params[:id], status: %w[failed pending])
      item.destroy!
      render json: state
    end
  end

  def remove
    change do |rules|
      remaining = rules.reject { |r| r["sourceId"] == params.require(:sourceId) }
      raise ActiveRecord::RecordNotFound if remaining == rules
      remaining
    end
  end

  def restore
    change { @master.editions.find(params.require(:edition)).rules }
  end

  private

  def apply_update(rules, item)
    now = Time.current
    rule = item.payload.merge("status" => "approved", "checkedAt" => item.updated_at.iso8601)
    item.update!(status: "approved")
    item.source&.update!(last_applied_at: now)
    rules.reject { |old| old["sourceId"] == rule["sourceId"] } + [rule]
  end

  def enqueue_run(ids:, request_key:, force:)
    if KnowledgeExtractor.ai_enabled?
      estimated = ids.size * KnowledgeExtractor::ESTIMATED_YEN_PER_SOURCE
      if estimated > KnowledgeExtractor.max_cost_yen
        return render json: { error: "更新の見積もり費用（約#{estimated.round(1)}円）が上限（#{KnowledgeExtractor.max_cost_yen}円）を超えるため開始できません。" }, status: :unprocessable_entity
      end
    end

    @master.with_lock do
      existing = @master.update_runs.find_by(request_key: request_key)
      if existing
        return render json: state.merge(acceptedRun: existing.public_fields), status: :accepted
      end

      found_ids = @master.sources.where(id: ids).pluck(:id)
      return head :not_found unless found_ids.size == ids.size

      run = @master.update_runs.create!(
        request_key: request_key,
        status: "queued",
        extractor: KnowledgeExtractor.mode,
        model_version: KnowledgeExtractor.model_version,
        prompt_version: KnowledgeExtractor::PROMPT_VERSION,
        force: !!force,
        source_ids: ids
      )
      @master.sources.where(id: ids).update_all(last_status: "queued", updated_at: Time.current)
      ExtractRunJob.perform_later(run.id)
      render json: state.merge(acceptedRun: run.public_fields), status: :accepted
    end
  end

  def local_only
    # JSON + custom header, same-origin fetch through the loopback Vite proxy.
    unless request.local? && request.headers["X-Gakumas"] == "local" &&
        (request.get? || request.media_type == "application/json") &&
        [nil, "same-origin"].include?(request.headers["Sec-Fetch-Site"])
      head :forbidden
    end
  end

  def select_master
    @master = Master.find_by!(revision: params.require(:master))
  end

  def change
    @master.with_lock do
      active = @master.current
      if params[:base] != (active&.id || 0)
        head :conflict
      else
        @master.editions.create!(rules: []) unless active
        @master.publish!(yield(active&.rules || []))
        render json: state
      end
    end
  end

  def state
    active = @master.current
    other_masters = Master.where.not(id: @master.id).order(id: :desc).filter_map do |m|
      ed = m.current
      next unless ed&.rules&.any?
      { revision: m.revision, editionVersion: ed.id, ruleCount: ed.rules.size }
    end
    {
      master: @master.revision,
      version: active&.id || 0,
      rules: active&.rules || [],
      publishedAt: active&.created_at,
      previous: @master.editions.order(id: :desc).offset(1).limit(3).as_json(only: [:id, :created_at]),
      updates: @master.updates.where.not(status: "approved").order(id: :desc).limit(50).map(&:public_fields),
      sources: @master.sources.order(id: :desc).limit(100).map(&:public_fields),
      runs: @master.update_runs.order(id: :desc).limit(15).map(&:public_fields),
      extractor: KnowledgeExtractor.status_summary,
      examples: KnowledgeExtractor.example_sources(@master),
      otherMasters: other_masters,
    }
  end
end
