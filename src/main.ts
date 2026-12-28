import { marked } from "marked";
import specification from "../docs/specification.md?raw";
import roadmap from "../docs/roadmap.md?raw";
import sources from "../docs/master-data-sources.md?raw";
import implementation from "../docs/implementation.md?raw";

import technology from "../docs/technology.md?raw";

import migration from "../docs/migration.md?raw";

const main = document.querySelector("main")!;
const nav = document.querySelector("nav")!;
// Only render the checked-in document. Never pass imported or AI-generated content here.
const documentText = [specification, roadmap, sources, implementation, technology, migration]
  .map((text, index) => index === 0 ? text : text.replace(/^# .+\n/, ""))
  .join("\n")
  .replaceAll("](roadmap.md#実用化の優先順位)", "](#section-8)")
  .replaceAll("](evaluation-audit.md)", "](https://github.com/kab0718/gakumas-deck-planner/blob/main/docs/evaluation-audit.md)")
  .replaceAll("](knowledge-manual-verification.md)", "](https://github.com/kab0718/gakumas-deck-planner/blob/main/docs/knowledge-manual-verification.md)")
  .replaceAll("](roadmap.md)", "](#section-8)")
  .replaceAll("](master-data-sources.md)", "](#section-10)")
  .replaceAll("](implementation.md)", "](#section-11)")
  .replaceAll("](technology.md)", "](#section-13)")
  .replaceAll("](migration.md)", "](#section-14)");
main.innerHTML = marked.parse(documentText, { async: false });

const sections = [...main.querySelectorAll("h2")];
const links = sections.map((section, index) => {
  section.id = "section-" + (index + 1);
  const link = document.createElement("a");
  link.href = "#" + section.id;
  link.textContent = section.textContent;
  nav.append(link);
  return link;
});

for (const table of main.querySelectorAll("table")) {
  const wrapper = document.createElement("div");
  wrapper.className = "scroll";
  wrapper.tabIndex = 0;
  table.replaceWith(wrapper);
  wrapper.append(table);
}

function updateSection() {
  let current = -1;
  sections.forEach((section, index) => {
    if (section.getBoundingClientRect().top <= 100) current = index;
  });
  if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2) {
    current = sections.length - 1;
  }
  links.forEach((link, index) => {
    if (index === current) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  });
}

document.querySelector("button")!.addEventListener("click", () => window.print());
window.addEventListener("scroll", updateSection, { passive: true });
window.addEventListener("resize", updateSection);
sections.find(s => "#" + s.id === location.hash)?.scrollIntoView();
updateSection();
