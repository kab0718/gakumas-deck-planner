require "json"
fixture = JSON.parse(Rails.root.join("../fixtures/hif-v1.json").read)
Master.register!(fixture.fetch("version"), fixture.fetch("cards"))
snapshot = Rails.root.join("../../gakumas-research/support.json")
if snapshot.file?
  data = JSON.parse(snapshot.read)
  Master.register!(data.fetch("meta").fetch("revision"), data.fetch("supports"))
end
