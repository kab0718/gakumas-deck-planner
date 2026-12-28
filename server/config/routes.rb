Rails.application.routes.draw do
  get "/api/masters", to: "masters#index"
  get "/api/masters/:revision", to: "masters#show", constraints: { revision: /[^\/]+/ }

  get "/api/knowledge", to: "knowledge#show"
  post "/api/knowledge", to: "knowledge#create"
  post "/api/knowledge/sources", to: "knowledge#create_source"
  post "/api/knowledge/sources/:id/remove", to: "knowledge#remove_source"
  post "/api/knowledge/runs", to: "knowledge#create_run"
  post "/api/knowledge/runs/:id/retry_failed", to: "knowledge#retry_failed_run"
  post "/api/knowledge/approve_batch", to: "knowledge#approve_batch"
  post "/api/knowledge/migrate", to: "knowledge#migrate"
  post "/api/knowledge/:id/approve", to: "knowledge#approve"
  post "/api/knowledge/:id/dismiss", to: "knowledge#dismiss"
  post "/api/knowledge/:id/retry", to: "knowledge#retry_update"
  post "/api/knowledge/restore", to: "knowledge#restore"
  post "/api/knowledge/remove", to: "knowledge#remove"
end
