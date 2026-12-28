# Processes a batch UpdateRun (up to 5 sources) asynchronously via Solid Queue.
class ExtractRunJob < ApplicationJob
  def perform(run_id)
    run = UpdateRun.find(run_id)
    sources = nil
    run.with_lock do
      return unless run.status == "queued"
      run.update!(status: "running")
      sources = run.master.sources.where(id: run.source_ids).index_by(&:id)
    end

    extractor = KnowledgeExtractor.for_run(run)
    results = []
    totals = { "apiCalls" => 0, "inputTokens" => 0, "outputTokens" => 0, "estimatedYen" => 0.0 }
    succeeded = 0
    failed = 0

    run.source_ids.each_with_index do |sid, idx|
      source = sources[sid]
      next unless source

      outcome = extractor.extract(source: source, master: run.master, force: run.force)
      usage = outcome.usage || {}
      totals["apiCalls"] += usage["apiCalls"].to_i
      totals["inputTokens"] += usage["inputTokens"].to_i
      totals["outputTokens"] += usage["outputTokens"].to_i
      totals["estimatedYen"] = (totals["estimatedYen"] + usage["estimatedYen"].to_f).round(3)

      checked_at = Time.current
      if outcome.status == "unchanged"
        source.update!(last_status: "unchanged", last_error_kind: nil, last_error: nil, last_checked_at: checked_at)
        succeeded += 1
        results << {
          "sourceId" => source.id, "url" => source.canonical_url, "title" => source.title,
          "status" => "unchanged", "skipped" => true, "updateIds" => [], "usage" => usage,
        }
      elsif outcome.status == "ok" && outcome.rule.is_a?(Hash)
        rule = outcome.rule.merge("url" => source.canonical_url, "sourceId" => source.canonical_url)
        card = run.master.cards[rule["cardId"]]
        problem, error_kind = CheckSourceJob.classify_validation(rule, card)
        req_key = "run-#{run.id}-s-#{source.id}-#{idx}"
        update = run.master.updates.find_or_initialize_by(request_key: req_key)
        update.assign_attributes(
          source: source,
          update_run: run,
          payload: rule,
          status: problem ? "failed" : "pending",
          problem: problem,
          error_kind: error_kind
        )
        update.save!

        if problem
          failed += 1
          source.update!(
            last_status: "failed", last_error_kind: error_kind, last_error: problem,
            last_checked_at: checked_at, content_fingerprint: outcome.fingerprint
          )
          results << {
            "sourceId" => source.id, "url" => source.canonical_url, "title" => source.title,
            "status" => "failed", "errorKind" => error_kind, "problem" => problem,
            "updateIds" => [update.id], "usage" => usage,
          }
        else
          succeeded += 1
          source.update!(
            last_status: "ok", last_error_kind: nil, last_error: nil,
            last_checked_at: checked_at, content_fingerprint: outcome.fingerprint
          )
          results << {
            "sourceId" => source.id, "url" => source.canonical_url, "title" => source.title,
            "status" => "pending", "updateIds" => [update.id], "usage" => usage,
          }
        end
      else
        failed += 1
        err_kind = outcome.error_kind || "fetch_error"
        prob = outcome.problem || "情報源を解析できませんでした。"
        source.update!(last_status: "failed", last_error_kind: err_kind, last_error: prob, last_checked_at: checked_at)
        results << {
          "sourceId" => source.id, "url" => source.canonical_url, "title" => source.title,
          "status" => "failed", "errorKind" => err_kind, "problem" => prob,
          "updateIds" => [], "usage" => usage,
        }
      end
    end

    final_status =
      if failed.zero?
        "completed"
      elsif succeeded.positive?
        "partial"
      else
        "failed"
      end

    run.update!(status: final_status, results: results, usage: totals, finished_at: Time.current)
  end
end
