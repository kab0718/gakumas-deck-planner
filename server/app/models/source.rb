class Source < ApplicationRecord
  KINDS = %w[youtube article].freeze
  GOALS = %w[qualifier_stable final_high].freeze
  STATUSES = %w[unfetched queued ok unchanged failed].freeze

  belongs_to :master
  has_many :updates

  validates :canonical_url, presence: true, uniqueness: { scope: :master_id }
  validates :title, presence: true, length: { maximum: 120 }
  validates :kind, inclusion: { in: KINDS }
  validates :goal, inclusion: { in: GOALS }
  validates :last_status, inclusion: { in: STATUSES }

  def self.kind_for(canonical_url)
    canonical_url.to_s.start_with?("https://www.youtube.com/watch?v=") ? "youtube" : "article"
  end

  def public_fields
    {
      id: id,
      url: canonical_url,
      title: title,
      kind: kind,
      goal: goal,
      status: last_status,
      errorKind: last_error_kind,
      error: last_error,
      fingerprint: content_fingerprint,
      lastCheckedAt: last_checked_at,
      lastAppliedAt: last_applied_at,
    }
  end
end
