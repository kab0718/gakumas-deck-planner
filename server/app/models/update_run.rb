class UpdateRun < ApplicationRecord
  MAX_SOURCES = 5
  STATUSES = %w[queued running completed partial failed].freeze

  belongs_to :master
  has_many :updates

  validates :request_key, format: { with: /\A[a-zA-Z0-9_-]{8,80}\z/ }, uniqueness: { scope: :master_id }
  validates :status, inclusion: { in: STATUSES }

  def public_fields
    {
      id: id,
      status: status,
      extractor: extractor,
      modelVersion: model_version,
      promptVersion: prompt_version,
      force: force,
      sourceIds: source_ids,
      results: results,
      usage: usage,
      createdAt: created_at,
      finishedAt: finished_at,
    }
  end
end
