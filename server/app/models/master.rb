class Master < ApplicationRecord
  has_many :updates
  has_many :editions
  has_many :sources
  has_many :update_runs

  def self.register!(revision, rows)
    cards = rows.to_h do |row|
      [row.fetch("id"), { "name" => row["name"] || row["id"], "plan" => row.fetch("plan"),
                          "max" => (row["cap"] || row.fetch("caps")).last }]
    end
    raise "Invalid master" unless cards.size == rows.size && cards.any?
    master = find_or_create_by!(revision: revision) { |record| record.cards = cards }
    raise "Master revision already used" if master.cards != cards
    master
  end

  def current
    editions.order(id: :desc).first
  end

  def publish!(rules)
    editions.create!(rules: rules)
    editions.order(id: :desc).offset(4).destroy_all
  end
end
