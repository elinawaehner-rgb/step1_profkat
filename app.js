"use strict";

const FIELD_PATTERN = /(^|\s)#(\d{1,3}\*?[a-z]?)(?=\s|$)/g;
const REPEATABLE_FIELDS = new Set(["012", "1*", "2", "3", "17c", "17d", "18", "18a", "19", "24"]);
const state = {
  records: [],
  selectedId: null,
  activeFile: "",
  showJson: false,
};

const elements = {
  fileInput: document.querySelector("#file-input"),
  workspace: document.querySelector("#workspace"),
  welcome: document.querySelector("#welcome"),
  list: document.querySelector("#record-list"),
  emptyState: document.querySelector("#empty-state"),
  search: document.querySelector("#search-input"),
  gender: document.querySelector("#gender-filter"),
  issueFilter: document.querySelector("#issue-filter"),
  exportButton: document.querySelector("#export-button"),
  detail: document.querySelector("#detail-panel"),
  reportHeading: document.querySelector("#report-heading"),
  reportDetails: document.querySelector("#report-details"),
  reportToggle: document.querySelector("#report-toggle"),
  toast: document.querySelector("#toast"),
};

elements.fileInput.addEventListener("change", handleFileSelection);
elements.search.addEventListener("input", renderList);
elements.gender.addEventListener("change", renderList);
elements.issueFilter.addEventListener("change", renderList);
elements.exportButton.addEventListener("click", exportFilteredRecords);
elements.reportToggle.addEventListener("click", toggleReport);

function handleFileSelection(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.addEventListener("load", () => {
    if (typeof reader.result !== "string") {
      showToast("Die Datei konnte nicht als Text gelesen werden.");
      return;
    }
    state.records = parseFile(reader.result);
    state.activeFile = file.name;
    state.selectedId = state.records[0]?.id ?? null;
    state.showJson = false;
    elements.workspace.hidden = false;
    elements.welcome.hidden = true;
    document.querySelector("#file-label").textContent = `Datei: ${file.name}`;
    renderAll();
  });
  reader.addEventListener("error", () => showToast("Fehler beim Lesen der Datei."));
  reader.readAsText(file, "UTF-8");
  event.target.value = "";
}

function parseFile(text) {
  const chunks = text.split(/^\s*##\s*$/m).map((chunk) => chunk.trim()).filter(Boolean);
  return chunks.map((raw, index) => parseRecord(raw, index + 1));
}

function parseRecord(raw, index) {
  const fields = Object.create(null);
  const issues = [];
  let currentField = null;
  const lines = raw.split(/\r?\n/);

  for (const line of lines) {
    const matches = [...line.matchAll(FIELD_PATTERN)];
    if (!matches.length) {
      if (line.trim() && currentField) {
        fields[currentField][fields[currentField].length - 1] += `\n${line.trim()}`;
      } else if (line.trim()) {
        issues.push(issue("import", `Zeile ohne erkennbares Feld: ${line.trim()}`));
      }
      continue;
    }

    for (let matchIndex = 0; matchIndex < matches.length; matchIndex += 1) {
      const match = matches[matchIndex];
      const tag = match[2];
      const tagStart = match.index + match[1].length;
      const valueStart = tagStart + 1 + tag.length;
      const next = matches[matchIndex + 1];
      const valueEnd = next ? next.index : line.length;
      const value = line.slice(valueStart, valueEnd).trim();
      currentField = tag;

      if (!fields[tag]) fields[tag] = [];
      fields[tag].push(value);
      if (!isKnownField(tag)) {
        issues.push(issue("import", `Feld #${tag} ist nicht im Zielschema definiert und wird nicht exportiert.`));
      }
    }
  }

  for (const [tag, values] of Object.entries(fields)) {
    if (!REPEATABLE_FIELDS.has(tag) && values.length > 1) {
      issues.push(issue("import", `Feld #${tag} kommt mehrfach vor; der erste Wert wird verwendet.`));
    }
  }

  const get = (tag) => fields[tag]?.[0] ?? "";
  const getAll = (tag) => fields[tag] ?? [];
  const name = parseName(get("1"), `#${index}`);
  const gender = get("011").trim();

  if (!get("0")) issues.push(issue("import", "Die Kennung #0 fehlt."));
  if (!get("1")) issues.push(issue("import", "Der Hauptname (#1) fehlt."));
  else if (!name.valid) issues.push(issue("import", "Der Hauptname (#1) entspricht nicht dem erwarteten Format „Nachname, Vorname (Geburtsjahr-Sterbejahr)“."));
  if (!gender) issues.push(issue("import", "Das Geschlecht (#011) fehlt."));
  else if (!/^(männlich|weiblich)$/i.test(gender)) issues.push(issue("format", `Unbekannter Geschlechtswert: „${gender}“.`));

  const json = convertRecord(fields, issues);
  return {
    id: `${index}-${get("0").trim() || "ohne-kennung"}`,
    index,
    raw,
    fields,
    json,
    issues: uniqueIssues(issues),
    name: name.display,
    gender,
    pk: json["(0) PK"],
    birth: json["(6+7) Lebensdaten"].Geburtsdatum,
    death: json["(6+7) Lebensdaten"].Sterbedatum,
    faculty: json["(2+3) Fakultätszugehörigkeit"].map((item) => item.Fakultät).filter(Boolean).join("; "),
  };
}

function isKnownField(tag) {
  return new Set([
    "0", "011", "012", "1", "1*", "1a", "1b", "1c", "1d", "2", "3", "4", "5", "6", "7", "7a", "8", "9", "10",
    "10a", "11", "12", "13", "14", "15", "15a", "16", "17a", "17b", "17c", "17d", "18", "18a", "19", "20",
    "21", "23", "24",
  ]).has(tag);
}

function issue(type, message) {
  return { type, message };
}

function uniqueIssues(issues) {
  return [...new Map(issues.map((item) => [`${item.type}:${item.message}`, item])).values()];
}

function parseName(value, fallback) {
  const text = value.replace(/^PIT\s+\S+\s*%\s*/i, "").trim();
  const match = text.match(/^([^,]+),\s*(.*?)\s*(?:\((\d{4})\s*-\s*(\d{4})\))?\.?$/);
  if (!match) {
    return {
      valid: false,
      display: text || fallback,
      data: { PIT: (value.match(/^PIT\s+(\S+)\s*%/) || [])[1] ?? "", Nachname: text, Vorname: "", Geburtsjahr: "", Sterbejahr: "" },
    };
  }
  const pit = (value.match(/^PIT\s+(\S+)\s*%/) || [])[1] ?? "";
  const display = `${match[2]} ${match[1]}`.trim();
  return {
    valid: true,
    display: display || fallback,
    data: { PIT: pit, Nachname: match[1].trim(), Vorname: match[2].trim(), Geburtsjahr: match[3] ?? "", Sterbejahr: match[4] ?? "" },
  };
}

function cleanStatusText(value) {
  return value.replace(/\{[^}]*\}\s*/g, "").trim().replace(/\s*\.$/, "");
}

function splitList(values, separators = /;\s*/) {
  return values.flatMap((value) => value.split(separators)).map((item) => item.trim().replace(/\s*\.$/, "")).filter(Boolean);
}

function parseYearRange(value, index, issues) {
  const match = value.trim().match(/^(\d{4})\s*-\s*(\d{4})?$/);
  if (!value.trim()) return { Anfangsjahr: "", Endjahr: "" };
  if (!match) {
    issues.push(issue("format", `Tätigkeitszeitraum „${value}“ in #2 ist nicht als Jahr-Jahr erkennbar.`));
    return { Anfangsjahr: value.trim(), Endjahr: "" };
  }
  if (match[2] && Number(match[2]) < Number(match[1])) {
    issues.push(issue("format", `Endjahr vor Anfangsjahr im #2-Zeitraum „${value}“.`));
  }
  return { Anfangsjahr: match[1], Endjahr: match[2] ?? "" };
}

function parseLifeDate(value, label, issues) {
  const text = value.trim();
  const empty = { date: "", place: "" };
  if (!text) return empty;
  const match = text.match(/^(.+?)\s*(\(\(o.*)$/);
  const date = (match ? match[1] : text).trim();
  const marker = match?.[2];
  let place = "";
  if (marker) {
    const placeMatch = marker.match(/^\(\(o(.+?)\)\)$/);
    if (placeMatch) place = placeMatch[1].trim();
    else issues.push(issue("format", `Ortsmarkierung in ${label} (#${label === "Geburtsdatum" ? "6" : "7"}) ist nicht korrekt geschlossen.`));
  } else if (/\(\(o/.test(text)) {
    issues.push(issue("format", `Ortsmarkierung in ${label} ist fehlerhaft.`));
  }

  if (!isPlausibleDate(date)) {
    issues.push(issue("format", `${label} „${date}“ hat kein gültiges Format (TT.MM.JJJJ oder JJJJ).`));
  }
  if (!place && marker) issues.push(issue("format", `Der Ort für ${label} konnte nicht ausgelesen werden.`));
  return { date, place };
}

function isPlausibleDate(value) {
  if (/^\d{4}$/.test(value)) return true;
  const match = value.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  if (!match) return false;
  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function parseSpouses(value) {
  if (!value.trim()) return [];
  return value.split(/;\s*(?=[a-z]\)\s*)/i).map((fragment) => {
    const text = fragment.replace(/^[a-z]\)\s*/i, "").trim();
    const year = (text.match(/^(\d{4})\s+/) || [])[1] ?? "";
    const remainder = year ? text.slice(year.length).trim() : text;
    const daughterIndex = remainder.search(/,\s*(?:Tochter|Sohn)\s+(?:des|der)\s+/i);
    const name = daughterIndex >= 0 ? remainder.slice(0, daughterIndex).trim() : remainder.split(/,\s*(?=Witwe|Witwer|geb\.)/i)[0].trim();
    let father = "";
    let note = "";
    if (daughterIndex >= 0) {
      const parentText = remainder.slice(daughterIndex).replace(/^,\s*(?:Tochter|Sohn)\s+(?:des|der)\s+/i, "");
      const noteMatch = parentText.match(/,\s*((?:Witwe|Witwer)\b.*)$/i);
      if (noteMatch) {
        note = noteMatch[1].trim();
        father = parentText.slice(0, noteMatch.index).trim();
      } else father = parentText.trim();
    } else {
      note = remainder.slice(name.length).replace(/^,\s*/, "").trim();
    }
    const entry = { Eheschließung: year, Vorname: name };
    if (father) entry.Vater = father;
    if (note) entry.Bemerkung = note.replace(/\.$/, "");
    return entry;
  }).filter((entry) => entry.Eheschließung || entry.Vorname);
}

function parseReferences(values, groupUat = false) {
  const items = [];
  for (const value of values) {
    const markers = [...value.matchAll(/\*{1,2}(?:ao|nz)\s+/gi)];
    for (let index = 0; index < markers.length; index += 1) {
      const marker = markers[index];
      const start = marker.index + marker[0].length;
      const end = markers[index + 1]?.index ?? value.length;
      const reference = value.slice(start, end).trim().replace(/\s*\.$/, "");
      if (reference) items.push(reference);
    }
    if (markers.length === 0 && value.trim()) items.push(value.trim().replace(/\s*\.$/, ""));
  }
  if (!groupUat) return items;
  return {
    UAT: items.filter((item) => /^UAT\b/i.test(item)),
    Andere: items.filter((item) => !/^UAT\b/i.test(item)),
  };
}

function convertRecord(fields, issues) {
  const get = (tag) => fields[tag]?.[0] ?? "";
  const all = (tag) => fields[tag] ?? [];
  const name = parseName(get("1"), "");
  const variants = all("1*").map((value) => parseName(value, "").data);

  const years = splitList(all("2"));
  const faculties = splitList(all("3"));
  if (years.length !== faculties.length && years.length && faculties.length) {
    issues.push(issue("format", `Es gibt ${years.length} Zeiträume (#2), aber ${faculties.length} Fakultätsangaben (#3).`));
  }
  const affiliations = Array.from({ length: Math.max(years.length, faculties.length) }, (_, index) => ({
    ...parseYearRange(years[index] ?? "", index, issues),
    Fakultät: (faculties[index] ?? "").trim().replace(/\s*\.$/, ""),
  })).filter((item) => item.Anfangsjahr || item.Endjahr || item.Fakultät);

  const birth = parseLifeDate(get("6"), "Geburtsdatum", issues);
  const death = parseLifeDate(get("7"), "Sterbedatum", issues);
  const memberships = splitList(all("15"));
  const studentMemberships = splitList(all("15a"));

  const uniAffiliations = all("012").flatMap((value) => {
    const match = value.match(/^\s*UNIANG:\s*(.*)$/i);
    if (/^\s*NICHT_UNIANG:/i.test(value)) {
      issues.push(issue("import", `„${value.trim()}“ aus #012 hat kein Feld im Zielschema und wird nicht exportiert.`));
      return [];
    }
    if (match) return match[1].trim() ? [match[1].trim()] : [];
    issues.push(issue("import", `#012-Wert „${value}“ beginnt nicht mit „UNIANG:“ und wird nicht exportiert.`));
    return [];
  });

  const ignoredFields = ["1d", "16", "17a", "17b"].flatMap((tag) => all(tag).filter(Boolean).map((value) => `Feld #${tag} („${value}“) ist im JSON-Zielschema nicht abgebildet.`));
  ignoredFields.forEach((message) => issues.push(issue("import", message)));

  return {
    "(0) PK": get("0").trim().replace(/\s*\.\s*$/, ""),
    "(011) Geschlecht": get("011").trim(),
    "(012) Uni-Angehörigkeit": uniAffiliations,
    "(1) Name": name.data,
    "(1*) Namensvarianten": variants,
    "(1a) Kurzcharakterisierung": cleanStatusText(get("1a")),
    "(1b) Studium-in-Tübingen": cleanStatusText(get("1b")),
    "(1c) Biogramme": cleanStatusText(get("1c")),
    "(2+3) Fakultätszugehörigkeit": affiliations,
    "(4) Lehrfach": splitList(all("4"), /[;,]\s*/),
    "(5) Konfession": get("5").trim(),
    "(6+7) Lebensdaten": {
      Geburtsdatum: birth.date,
      Geburtsort: birth.place,
      Sterbedatum: death.date,
      Sterbeort: death.place,
      "(7a) Begräbnisdaten": get("7a").trim(),
    },
    "(8+9) Eltern": { Vater: get("8").trim(), Mutter: get("9").trim() },
    "(10) Ehepartner": parseSpouses(get("10")),
    "(10a) Kinder": splitList(all("10a")),
    "(11) Bildungsgang": splitList(all("11")),
    "(12) Berufslaufbahn": splitList(all("12")),
    "(13) Akademische-Ämter": splitList(all("13")),
    "(14) Titel": splitList(all("14")),
    "(15) Mitgliedschaft Wissenschaft": memberships,
    "(15a) Mitgliedschaft Studium": studentMemberships,
    "(17) Archivalische-Quellen": {
      UAT: parseReferences(all("17c"), true).UAT,
      Andere: [...parseReferences(all("17c"), true).Andere, ...parseReferences(all("17d"))],
    },
    "(18) Literatur": parseReferences(all("18")),
    "(18a) Online-Quellen": parseReferences(all("18a")),
    "(19) Bildnachweise": parseReferences(all("19")),
    "(20) Bemerkungen": splitList(all("20")),
    "(21) Bearbeiter": get("21").trim(),
    "(23) BIB": get("23").trim().replace(/^BIB\s*/i, "BIB"),
    "(24) GND": all("24").flatMap((value) => value.replace(/^GND\s*/i, "").split(/;\s*/)).map((value) => value.trim()).filter(Boolean),
  };
}

function renderAll() {
  renderStats();
  renderReport();
  renderList();
  renderDetail();
}

function renderStats() {
  const count = state.records.length;
  const importCount = state.records.filter((record) => record.issues.some((item) => item.type === "import")).length;
  const formatCount = state.records.filter((record) => record.issues.some((item) => item.type === "format")).length;
  document.querySelector("#stat-total").textContent = count;
  document.querySelector("#stat-import").textContent = importCount;
  document.querySelector("#stat-format").textContent = formatCount;
  document.querySelector("#stat-clean").textContent = state.records.filter((record) => !record.issues.length).length;
}

function renderReport() {
  const importIssues = state.records.flatMap((record) => record.issues.filter((item) => item.type === "import").map((item) => ({ ...item, index: record.index, name: record.name })));
  const formatIssues = state.records.flatMap((record) => record.issues.filter((item) => item.type === "format").map((item) => ({ ...item, index: record.index, name: record.name })));
  const flagged = new Set([...importIssues, ...formatIssues].map((item) => item.index)).size;
  const recordWord = state.records.length === 1 ? "Eintrag" : "Einträge";
  elements.reportHeading.textContent = `${state.records.length} ${recordWord} geprüft · ${flagged} mit Hinweisen`;
  elements.reportDetails.replaceChildren();

  if (!importIssues.length && !formatIssues.length) {
    const ok = document.createElement("p");
    ok.className = "report-ok";
    ok.textContent = "Keine Import- oder Formatprobleme erkannt.";
    elements.reportDetails.append(ok);
    return;
  }

  for (const [label, issues] of [["Importprobleme", importIssues], ["Format-Hinweise", formatIssues]]) {
    if (!issues.length) continue;
    const section = document.createElement("div");
    const heading = document.createElement("strong");
    heading.textContent = `${label} (${issues.length})`;
    const list = document.createElement("ul");
    for (const item of issues.slice(0, 100)) {
      const li = document.createElement("li");
      li.textContent = `Eintrag ${item.index} · ${item.name}: ${item.message}`;
      list.append(li);
    }
    if (issues.length > 100) {
      const li = document.createElement("li");
      li.textContent = `Weitere ${issues.length - 100} Hinweise sind in den einzelnen Einträgen sichtbar.`;
      list.append(li);
    }
    section.append(heading, list);
    elements.reportDetails.append(section);
  }
}

function renderList() {
  const filtered = getFilteredRecords();
  elements.list.replaceChildren();
  elements.emptyState.hidden = filtered.length !== 0;
  document.querySelector("#visible-count").textContent = filtered.length;
  elements.exportButton.disabled = filtered.length === 0;

  for (const record of filtered) {
    const row = document.createElement("tr");
    row.tabIndex = 0;
    row.className = [
      record.id === state.selectedId ? "selected" : "",
      record.issues.length ? "has-issues" : "",
    ].filter(Boolean).join(" ");
    row.setAttribute("aria-label", `${record.name}, ${record.issues.length ? `${record.issues.length} Hinweise` : "keine Hinweise"}`);
    const identity = document.createElement("td");
    const name = document.createElement("span");
    name.className = "record-name";
    name.textContent = record.name || "Unbekannter Name";
    const id = document.createElement("span");
    id.className = "record-id";
    id.textContent = record.pk || `Eintrag ${record.index}`;
    identity.append(name, id);

    const life = document.createElement("td");
    life.textContent = [record.birth, record.death].filter(Boolean).join(" – ") || "—";
    const faculty = document.createElement("td");
    faculty.className = "faculty-cell";
    faculty.textContent = record.faculty || "—";
    const status = document.createElement("td");
    const chip = document.createElement("span");
    const hasImportIssue = record.issues.some((item) => item.type === "import");
    chip.className = `status-chip${record.issues.length ? " has-issues" : ""}${hasImportIssue ? " import-issue" : ""}`;
    chip.textContent = record.issues.length ? `${record.issues.length} Hinweis${record.issues.length === 1 ? "" : "e"}` : "Geprüft";
    status.append(chip);
    row.append(identity, life, faculty, status);
    row.addEventListener("click", () => selectRecord(record.id));
    row.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        selectRecord(record.id);
      }
    });
    elements.list.append(row);
  }
}

function getFilteredRecords() {
  const query = elements.search.value.trim().toLocaleLowerCase("de");
  const gender = elements.gender.value;
  const issueFilter = elements.issueFilter.value;
  return state.records.filter((record) => {
    if (gender === "unbekannt" && /^(männlich|weiblich)$/i.test(record.gender)) return false;
    if (gender && gender !== "unbekannt" && record.gender.toLocaleLowerCase("de") !== gender) return false;
    if (issueFilter === "issues" && !record.issues.length) return false;
    if (issueFilter === "clean" && record.issues.length) return false;
    if (!query) return true;
    return `${record.name} ${record.pk} ${record.faculty} ${record.raw}`.toLocaleLowerCase("de").includes(query);
  });
}

function selectRecord(id) {
  state.selectedId = id;
  state.showJson = false;
  renderList();
  renderDetail();
}

function renderDetail() {
  const record = state.records.find((item) => item.id === state.selectedId);
  if (!record) {
    elements.detail.innerHTML = '<div class="detail-empty"><span class="empty-illustration" aria-hidden="true">↖</span><h2>Eintrag auswählen</h2><p>Wähle links einen Datensatz aus, um Details und das zugehörige JSON anzuzeigen.</p></div>';
    return;
  }
  elements.detail.replaceChildren();
  const header = document.createElement("div");
  header.className = "detail-header";
  const avatar = document.createElement("div");
  avatar.className = `avatar${record.gender.toLowerCase() === "weiblich" ? " female" : ""}`;
  avatar.setAttribute("role", "img");
  avatar.setAttribute("aria-label", `Platzhalterbild: ${record.gender || "unbekannt"}`);
  const heading = document.createElement("div");
  heading.className = "detail-heading";
  heading.innerHTML = `<p class="eyebrow">EINTRAG ${record.index} · ${record.pk ? escapeHtml(record.pk) : "OHNE KENNUNG"}</p><h2></h2><p></p>`;
  heading.querySelector("h2").textContent = record.name || "Unbekannter Name";
  heading.querySelector("p:last-child").textContent = [record.json["(1) Name"].Geburtsjahr, record.json["(1) Name"].Sterbejahr].filter(Boolean).join(" – ") || "Lebensdaten nicht angegeben";
  header.append(avatar, heading);
  elements.detail.append(header);

  const actions = document.createElement("div");
  actions.className = "detail-actions";
  const formButton = makeButton("Formularansicht", !state.showJson);
  const jsonButton = makeButton("JSON anzeigen", state.showJson);
  formButton.addEventListener("click", () => { state.showJson = false; renderDetail(); });
  jsonButton.addEventListener("click", () => { state.showJson = true; renderDetail(); });
  actions.append(formButton, jsonButton);
  elements.detail.append(actions);

  if (record.issues.length) {
    const issueList = document.createElement("div");
    issueList.className = "issue-list";
    for (const item of record.issues) {
      const line = document.createElement("div");
      line.className = `issue-item${item.type === "import" ? " import" : ""}`;
      line.textContent = `${item.type === "import" ? "Importproblem" : "Format-Hinweis"}: ${item.message}`;
      issueList.append(line);
    }
    elements.detail.append(issueList);
  }

  if (state.showJson) {
    const pre = document.createElement("pre");
    pre.className = "json-view";
    pre.textContent = JSON.stringify(record.json, null, 2);
    elements.detail.append(pre);
  } else {
    elements.detail.append(renderForm(record.json));
  }
}

function makeButton(label, pressed) {
  const button = document.createElement("button");
  button.className = "small-button";
  button.type = "button";
  button.textContent = label;
  button.setAttribute("aria-pressed", String(pressed));
  return button;
}

function renderForm(data) {
  const wrapper = document.createElement("div");
  wrapper.className = "detail-groups";
  for (const [group, value] of Object.entries(data)) {
    const section = document.createElement("section");
    section.className = "detail-group";
    const title = document.createElement("h3");
    title.textContent = group;
    section.append(title);
    if (Array.isArray(value)) {
      if (value.length) value.forEach((item, index) => appendField(section, `Eintrag ${index + 1}`, item));
      else appendField(section, "Wert", "");
    } else if (value && typeof value === "object") {
      for (const [key, nested] of Object.entries(value)) {
        if (Array.isArray(nested)) {
          appendField(section, key, nested.length ? nested.join("; ") : "");
        } else appendField(section, key, nested);
      }
    } else appendField(section, "Wert", value);
    wrapper.append(section);
  }
  return wrapper;
}

function appendField(section, label, value) {
  const row = document.createElement("dl");
  row.className = "detail-field";
  const term = document.createElement("dt");
  term.textContent = label;
  const description = document.createElement("dd");
  if (value && typeof value === "object") {
    description.textContent = Object.entries(value).map(([key, item]) => `${key}: ${item}`).join(" · ");
  } else description.textContent = String(value ?? "");
  if (!description.textContent) {
    description.textContent = "—";
    description.className = "empty-value";
  }
  row.append(term, description);
  section.append(row);
}

function exportFilteredRecords() {
  const records = getFilteredRecords();
  if (!records.length) {
    showToast("Es gibt keine Einträge zum Exportieren.");
    return;
  }
  const blob = new Blob([`${JSON.stringify(records.map((record) => record.json), null, 2)}\n`], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${state.activeFile.replace(/\.txt$/i, "") || "profkat"}-export.json`;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast(`${records.length} ${records.length === 1 ? "Eintrag" : "Einträge"} als JSON exportiert.`);
}

function toggleReport() {
  const isExpanded = elements.reportToggle.getAttribute("aria-expanded") === "true";
  elements.reportToggle.setAttribute("aria-expanded", String(!isExpanded));
  elements.reportToggle.textContent = isExpanded ? "Details anzeigen" : "Details ausblenden";
  elements.reportDetails.hidden = isExpanded;
}

function showToast(message) {
  elements.toast.textContent = message;
  elements.toast.classList.add("visible");
  window.clearTimeout(showToast.timeoutId);
  showToast.timeoutId = window.setTimeout(() => elements.toast.classList.remove("visible"), 3000);
}

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}
