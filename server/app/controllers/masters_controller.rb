class MastersController < ActionController::API
  before_action :local_only
  rescue_from ActiveRecord::RecordNotFound, with: -> { head :not_found }

  def index
    masters = Master.order(id: :desc).map do |m|
      active = m.current
      {
        revision: m.revision,
        cardCount: m.cards.size,
        editionVersion: active&.id || 0,
        ruleCount: active&.rules&.size || 0,
        updatedAt: m.updated_at,
      }
    end
    render json: { masters: masters }
  end

  def show
    master = Master.find_by!(revision: params[:revision])
    active = master.current
    render json: {
      revision: master.revision,
      cards: master.cards,
      editionVersion: active&.id || 0,
      ruleCount: active&.rules&.size || 0,
      updatedAt: master.updated_at,
    }
  end

  private

  def local_only
    unless request.local? && request.headers["X-Gakumas"] == "local" &&
        request.get? && [nil, "same-origin"].include?(request.headers["Sec-Fetch-Site"])
      head :forbidden
    end
  end
end
