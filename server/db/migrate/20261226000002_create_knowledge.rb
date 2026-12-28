class CreateKnowledge < ActiveRecord::Migration[8.1]
  def change
    create_table :masters do |t|
      t.string :revision, null: false, index: { unique: true }
      t.jsonb :cards, null: false
      t.timestamps
    end
    create_table :updates do |t|
      t.references :master, null: false, foreign_key: true
      t.string :request_key, null: false
      t.string :status, null: false, default: "queued"
      t.jsonb :payload, null: false
      t.string :problem
      t.timestamps
      t.index [:master_id, :request_key], unique: true
    end
    create_table :editions do |t|
      t.references :master, null: false, foreign_key: true
      t.jsonb :rules, null: false, default: []
      t.timestamps
    end
  end
end
