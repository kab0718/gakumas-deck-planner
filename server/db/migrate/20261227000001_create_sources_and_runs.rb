class CreateSourcesAndRuns < ActiveRecord::Migration[8.1]
  def change
    create_table :sources do |t|
      t.references :master, null: false, foreign_key: true
      t.string :canonical_url, null: false
      t.string :title, null: false
      t.string :kind, null: false
      t.string :goal, null: false, default: "qualifier_stable"
      t.string :content_fingerprint
      t.string :last_status, null: false, default: "unfetched"
      t.string :last_error_kind
      t.string :last_error
      t.datetime :last_checked_at
      t.datetime :last_applied_at
      t.timestamps
      t.index [:master_id, :canonical_url], unique: true
    end

    create_table :update_runs do |t|
      t.references :master, null: false, foreign_key: true
      t.string :request_key, null: false
      t.string :status, null: false, default: "queued"
      t.string :extractor, null: false, default: "fixture"
      t.string :model_version, null: false, default: "offline-fixture-v1"
      t.string :prompt_version, null: false, default: "extract-v1"
      t.boolean :force, null: false, default: false
      t.jsonb :source_ids, null: false, default: []
      t.jsonb :results, null: false, default: []
      t.jsonb :usage, null: false, default: {}
      t.datetime :finished_at
      t.timestamps
      t.index [:master_id, :request_key], unique: true
    end

    change_table :updates do |t|
      t.references :source, null: true, foreign_key: { on_delete: :nullify }
      t.references :update_run, null: true, foreign_key: { on_delete: :nullify }
      t.string :error_kind
    end
  end
end
