class Update < ApplicationRecord
  belongs_to :master
  belongs_to :source, optional: true
  belongs_to :update_run, optional: true
  validates :request_key, format: { with: /\A[a-zA-Z0-9_-]{8,80}\z/ }
  validates :payload, presence: true
  def public_fields
    {
      id: id,
      status: status,
      rule: payload,
      problem: problem,
      errorKind: error_kind,
      sourceRecordId: source_id,
      runId: update_run_id,
      checkedAt: updated_at,
    }
  end
end
