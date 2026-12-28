require "uri"

# Validates a cited manual observation. No network clients or model credentials.
class CheckSourceJob < ApplicationJob
  def perform(id)
    update = Update.find(id)
    update.with_lock do
      return unless update.status == "queued"
      rule = update.payload
      card = update.master.cards[rule["cardId"]]
      problem, error_kind = self.class.classify_validation(rule, card)
      if problem
        update.update!(status: "failed", problem: problem, error_kind: error_kind)
      else
        url = self.class.canonical_url(rule["url"])
        update.update!(status: "pending", problem: nil, error_kind: nil, payload: rule.merge("sourceId" => url, "url" => url))
      end
    end
  end

  def self.classify_validation(r, card)
    return ["未登録のカードです", "unknown_card"] unless card
    unless r["modeId"] == "hif" && %w[qualifier_stable final_high].include?(r["goal"]) &&
      %w[sense logic anomaly].include?(r["planId"]) && [r["planId"], "any"].include?(card["plan"]) &&
      %w[owned helper].include?(r["slot"]) && %w[recommend caution].include?(r["direction"])
      return ["対象が不正です", "invalid_input"]
    end
    return ["必要Lvが範囲外です", "invalid_input"] unless r["minLevel"].is_a?(Integer) && r["minLevel"].between?(1, card["max"])
    unless %w[title position reason].all? { |key| r[key].is_a?(String) && r[key].strip.length.between?(1, 500) }
      return ["タイトル・参照位置・根拠を入力してください", "invalid_input"]
    end
    return ["公開HTTPS記事（クエリなし）またはYouTubeのURLを指定してください", "invalid_input"] unless canonical_url(r["url"])
    [nil, nil]
  end

  def self.canonical_url(raw)
    return unless raw.is_a?(String) && raw.bytesize <= 2048
    uri = URI.parse(raw)
    return unless uri.is_a?(URI::HTTPS) && uri.port == 443 && uri.userinfo.nil?
    host = uri.host.to_s.downcase
    return unless host.match?(/\A(?:[a-z0-9-]+\.)+[a-z]{2,}\z/) && !host.end_with?(".local", ".internal", ".localhost")
    query = URI.decode_www_form(uri.query.to_s).to_h
    if %w[youtu.be youtube.com www.youtube.com m.youtube.com].include?(host)
      video = host == "youtu.be" ? uri.path.delete_prefix("/") : query["v"]
      return unless video&.match?(/\A[\w-]{11}\z/)
      "https://www.youtube.com/watch?v=#{video}"
    else
      return if uri.query.present?
      uri.fragment = nil
      uri.normalize.to_s
    end
  rescue URI::Error, ArgumentError
    nil
  end
end
