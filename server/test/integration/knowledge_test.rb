require "test_helper"

class KnowledgeTest < ActionDispatch::IntegrationTest
  include ActiveJob::TestHelper

  setup do
    @master = Master.register!("test", [{ "id" => "H1", "plan" => "any", "caps" => [50] }])
    @headers = { "X-Gakumas" => "local" }
    @rule = { url: "https://youtu.be/g72Mvj8o5fU?t=42", title: "検証用", position: "0:42",
              modeId: "hif", goal: "qualifier_stable", planId: "sense", slot: "helper",
              cardId: "H1", minLevel: 31, direction: "recommend", reason: "SP補正を追加" }
  end

  def submit(key, rule = @rule)
    post "/api/knowledge", params: { master: "test", requestKey: key, rule: rule }, headers: @headers, as: :json
    assert_response :accepted
    response.parsed_body.fetch("id")
  end

  def change(action, base, **params)
    post "/api/knowledge/#{action}", params: params.merge(master: "test", base: base), headers: @headers, as: :json
  end

  test "deduplication, pending isolation, stale approval, removal and rollback" do
    id = nil
    assert_enqueued_jobs 1 do
      id = submit("request01")
      assert_equal id, submit("request01")
    end
    perform_enqueued_jobs
    assert_equal "pending", Update.find(id).status
    get "/api/knowledge", params: { master: "test" }, headers: @headers
    assert_equal [], response.parsed_body["rules"]
    change("#{id}/approve", 1)
    assert_response :conflict
    change("#{id}/approve", 0)
    assert_response :success
    version = response.parsed_body["version"]
    source = response.parsed_body["rules"].first.fetch("sourceId")
    assert_equal "https://www.youtube.com/watch?v=g72Mvj8o5fU", source
    change("remove", version, sourceId: source)
    assert_empty response.parsed_body["rules"]
    change("restore", response.parsed_body["version"], edition: version)
    assert_equal source, response.parsed_body["rules"].first["sourceId"]
    assert_equal 3, response.parsed_body["previous"].length
  end

  test "failed updates never replace active rules and can be retried" do
    good = submit("approved1")
    perform_enqueued_jobs
    change("#{good}/approve", 0)
    active = @master.current
    [ [ { cardId: "unknown" }, "未登録のカードです" ],
      [ { modeId: "nia" }, "対象が不正です" ],
      [ { minLevel: 51 }, "必要Lvが範囲外です" ],
      [ { title: "   " }, "タイトル・参照位置・根拠を入力してください" ],
      [ { url: "https://example.com/guide?ref=1" }, "公開HTTPS記事（クエリなし）またはYouTubeのURLを指定してください" ],
      [ { url: "https://localhost/secret" }, "公開HTTPS記事（クエリなし）またはYouTubeのURLを指定してください" ],
      [ { url: "https://user:password@example.com" }, "公開HTTPS記事（クエリなし）またはYouTubeのURLを指定してください" ],
      [ { url: "http://127.0.0.1/" }, "公開HTTPS記事（クエリなし）またはYouTubeのURLを指定してください" ] ].each_with_index do |(patch, expected_problem), i|
      id = submit("failed-00#{i}", @rule.merge(patch))
      perform_enqueued_jobs
      update = Update.find(id)
      assert_equal "failed", update.status
      assert_equal expected_problem, update.problem
      change("#{id}/approve",active.id)
      assert_response :not_found
      assert_equal active, @master.current
      assert_enqueued_jobs 1 do
        change("#{id}/retry",active.id)
        change("#{id}/retry",active.id)
      end
    end
  end

  test "failed and pending drafts can be dismissed, but approved updates cannot" do
    failed_id = submit("dismiss-fail", @rule.merge(url: "https://example.com/?bad=1"))
    pending_id = submit("dismiss-pend")
    approved_id = submit("dismiss-appr")
    perform_enqueued_jobs

    change("#{approved_id}/approve", 0)
    assert_response :success

    post "/api/knowledge/#{failed_id}/dismiss", params: { master: "test" }, headers: @headers, as: :json
    assert_response :success
    assert_not Update.exists?(failed_id)

    post "/api/knowledge/#{pending_id}/dismiss", params: { master: "test" }, headers: @headers, as: :json
    assert_response :success
    assert_not Update.exists?(pending_id)

    post "/api/knowledge/#{approved_id}/dismiss", params: { master: "test" }, headers: @headers, as: :json
    assert_response :not_found
    assert Update.exists?(approved_id)
  end

  test "source deduplication, batch 3-item partial run, retry failed only, and unchanged skip" do
    post "/api/knowledge/sources", params: {
      master: "test", url: "https://youtu.be/g72Mvj8o5fU?t=10", title: "解説動画", goal: "qualifier_stable"
    }, headers: @headers, as: :json
    assert_response :created
    post "/api/knowledge/sources", params: {
      master: "test", url: "https://www.youtube.com/watch?v=g72Mvj8o5fU", title: "解説動画（統合）", goal: "qualifier_stable"
    }, headers: @headers, as: :json
    assert_response :created
    assert_equal 1, @master.sources.count
    assert_equal "解説動画（統合）", @master.sources.first.title

    post "/api/knowledge/sources", params: {
      master: "test", url: "https://example.com/hif/unknown-card", title: "不明カード記事", goal: "qualifier_stable"
    }, headers: @headers, as: :json
    assert_response :created

    post "/api/knowledge/sources", params: {
      master: "test", url: "https://example.com/hif/fail-timeout", title: "タイムアウト記事", goal: "qualifier_stable"
    }, headers: @headers, as: :json
    assert_response :created

    post "/api/knowledge/sources", params: {
      master: "test", url: "https://example.com/bad?query=1", title: "不正URL", goal: "qualifier_stable"
    }, headers: @headers, as: :json
    assert_response :unprocessable_entity

    source_ids = @master.sources.order(:id).pluck(:id)
    assert_equal 3, source_ids.size

    # Idempotent batch submission
    assert_enqueued_jobs 1 do
      post "/api/knowledge/runs", params: { master: "test", requestKey: "batch-run-001", sourceIds: source_ids }, headers: @headers, as: :json
      assert_response :accepted
      post "/api/knowledge/runs", params: { master: "test", requestKey: "batch-run-001", sourceIds: source_ids }, headers: @headers, as: :json
      assert_response :accepted
    end
    run_id = response.parsed_body.dig("acceptedRun", "id")

    perform_enqueued_jobs
    run = UpdateRun.find(run_id)
    assert_equal "partial", run.status
    assert_equal 0, run.usage["apiCalls"]
    assert_equal %w[pending failed failed], run.results.map { |r| r["status"] }
    assert_equal [nil, "unknown_card", "timeout"], run.results.map { |r| r["errorKind"] }

    pending_id = run.results.first.fetch("updateIds").first
    unknown_id = run.results.second.fetch("updateIds").first

    # Approving valid draft succeeds; failed/unknown draft stays isolated and unapprovable
    change("#{pending_id}/approve", 0)
    assert_response :success
    assert_equal 1, response.parsed_body["rules"].size
    assert_not_nil @master.sources.find(source_ids.first).last_applied_at

    change("#{unknown_id}/approve", response.parsed_body["version"])
    assert_response :not_found

    # Retry failed only targets the 2 failed sources
    assert_enqueued_jobs 1 do
      post "/api/knowledge/runs/#{run_id}/retry_failed", params: { master: "test", requestKey: "retry-run-001" }, headers: @headers, as: :json
      assert_response :accepted
    end
    retry_run = UpdateRun.find(response.parsed_body.dig("acceptedRun", "id"))
    assert_equal source_ids[1, 2], retry_run.source_ids
    assert_equal true, retry_run.force

    # Second run on unchanged source skips re-extraction unless force: true
    post "/api/knowledge/runs", params: { master: "test", requestKey: "skip-run-001", sourceIds: [source_ids.first] }, headers: @headers, as: :json
    assert_response :accepted
    skip_id = response.parsed_body.dig("acceptedRun", "id")
    perform_enqueued_jobs
    assert_equal "unchanged", UpdateRun.find(skip_id).results.first["status"]
    assert_equal true, UpdateRun.find(skip_id).results.first["skipped"]

    # Rejects batches exceeding MAX_SOURCES (5)
    post "/api/knowledge/runs", params: { master: "test", requestKey: "too-many-001", sourceIds: [1, 2, 3, 4, 5, 6] }, headers: @headers, as: :json
    assert_response :unprocessable_entity
  end

  test "batch approval, master delivery API, and cross-master migration" do
    other = Master.register!("test-v2", [
      { "id" => "H1", "plan" => "any", "caps" => [50] },
      { "id" => "H2", "plan" => "sense", "caps" => [50] },
    ])
    @master.update!(cards: @master.cards.merge("H3" => { "name" => "H3", "plan" => "any", "max" => 50 }))

    u1 = submit("batch-a-01", @rule.merge(url: "https://example.com/a", cardId: "H1"))
    u2 = submit("batch-a-02", @rule.merge(url: "https://example.com/b", cardId: "H3"))
    perform_enqueued_jobs

    change("approve_batch", 0, ids: [u1, u2])
    assert_response :success
    assert_equal 2, response.parsed_body["rules"].size

    # Master delivery API (local only)
    get "/api/masters", headers: @headers
    assert_response :success
    revs = response.parsed_body["masters"].map { |m| m["revision"] }
    assert_includes revs, "test"
    assert_includes revs, "test-v2"

    get "/api/masters/test-v2", headers: @headers
    assert_response :success
    assert_equal %w[H1 H2].sort, response.parsed_body["cards"].keys.sort

    get "/api/masters"
    assert_response :forbidden

    # Migrate rules from test -> test-v2: H1 becomes pending, H3 (missing in test-v2) becomes failed
    post "/api/knowledge/migrate", params: {
      master: other.revision, fromMaster: "test", requestKey: "migrate-001"
    }, headers: @headers, as: :json
    assert_response :accepted
    perform_enqueued_jobs

    statuses = other.updates.order(:id).map { |u| [u.payload["cardId"], u.status, u.error_kind] }
    assert_equal [["H1", "pending", nil], ["H3", "failed", "unknown_card"]], statuses
  end

  test "budget guardrail blocks AI run before enqueuing when cost exceeds cap" do
    post "/api/knowledge/sources", params: {
      master: "test", url: "https://youtu.be/g72Mvj8o5fU", title: "動画1", goal: "qualifier_stable"
    }, headers: @headers, as: :json
    post "/api/knowledge/sources", params: {
      master: "test", url: "https://note.com/lively_ruff610/n/n4c6972bfeb38", title: "記事1", goal: "final_high"
    }, headers: @headers, as: :json
    ids = @master.sources.order(:id).pluck(:id)

    prev = %w[GAKUMAS_AI_ENABLED GEMINI_API_KEY GAKUMAS_MAX_COST_JPY].to_h { |k| [k, ENV[k]] }
    begin
      ENV["GAKUMAS_AI_ENABLED"] = "1"
      ENV["GEMINI_API_KEY"] = "test-key"
      ENV["GAKUMAS_MAX_COST_JPY"] = "1" # 2 sources * 2.0 yen = 4.0 > 1.0
      assert_no_enqueued_jobs do
        post "/api/knowledge/runs", params: { master: "test", requestKey: "over-budget-1", sourceIds: ids }, headers: @headers, as: :json
        assert_response :unprocessable_entity
      end
    ensure
      prev.each { |k, v| v.nil? ? ENV.delete(k) : ENV[k] = v }
    end
  end

  test "cross site and unauthenticated access rejected" do
    get "/api/knowledge", params: { master: "test" }
    assert_response :forbidden
    get "/api/knowledge", params: { master: "test" }, headers: @headers.merge("Sec-Fetch-Site"=>"cross-site")
    assert_response :forbidden
  end
end
