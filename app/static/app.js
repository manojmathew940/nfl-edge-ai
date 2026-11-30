const EXAMPLES = [
  ["2025 sack leader", "Who led the NFL in sacks in the 2025 regular season?"],
  ["Bills rushers 2025", "Rank all Buffalo Bills rushers in the 2025 regular season by rushing yards."],
  ["Best 3rd-down offense", "Which team had the best third-down conversion rate in the 2025 regular season?"],
  ["TE red zone targets", "Which tight end had the most red zone targets in the 2024 regular season?"],
  ["Most takeaways 2025", "Which team had the most takeaways in the 2025 regular season?"],
];
const HISTORY_KEY = "nfl-analyst-recent";
const HISTORY_LIMIT = 6;
const RAW_NUMBER_COLUMNS = /(^|_)(season|week|year|id)$/;
const SQL_KEYWORDS = /\b(SELECT|FROM|WHERE|GROUP BY|ORDER BY|HAVING|LIMIT|JOIN|LEFT JOIN|INNER JOIN|ON|AND|OR|NOT|IN|IS|NULL|AS|SUM|COUNT|AVG|MIN|MAX|ROUND|CASE|WHEN|THEN|ELSE|END|DESC|ASC|DISTINCT|WITH|BETWEEN|COALESCE|NULLIF|UNION|ALL)\b/g;

const $ = (selector) => document.querySelector(selector);
const form = $("#ask-form");
const questionInput = $("#question");
const askButton = $("#ask-button");
const modelSelect = $("#model");
const settingsButton = $("#settings-button");
const settingsMenu = $("#settings-menu");
const result = $("#result");
const resultBody = $("#result-body");
const loading = $("#loading");
const elapsed = $("#elapsed");
const errorBox = $("#error");
const answerBox = $("#answer");
const badge = $("#grounding-badge");
const groundingDetail = $("#grounding-detail");
const dataTable = $("#data-table");
const rowCount = $("#row-count");
const sqlBox = $("#sql");
const rawBox = $("#raw");

let timer = null;

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

// Answer markdown: paragraphs, "- " lists, **bold**, *italic*, and pipe tables.

function renderInlineMarkdown(value) {
  return escapeHtml(value)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\*(.+?)\*/g, "<em>$1</em>");
}

function parseMarkdownTableRow(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) {
    return null;
  }
  return trimmed.slice(1, -1).split("|").map((cell) => cell.trim());
}

function isMarkdownTableSeparator(line) {
  const cells = parseMarkdownTableRow(line);
  return Boolean(cells && cells.every((cell) => /^:?-{3,}:?$/.test(cell)));
}

function renderMarkdownTable(lines) {
  if (lines.length < 3 || !isMarkdownTableSeparator(lines[1])) {
    return null;
  }
  const headers = parseMarkdownTableRow(lines[0]);
  const rows = lines.slice(2).map(parseMarkdownTableRow);
  if (!headers || rows.some((row) => !row || row.length !== headers.length)) {
    return null;
  }
  const isNumeric = (cell) => /^-?[\d,.]+%?$/.test(cell.replaceAll("*", ""));
  const cell = (tag, value, numeric) =>
    `<${tag}${numeric ? ' class="num"' : ""}>${renderInlineMarkdown(value)}</${tag}>`;
  const numericColumns = headers.map((_, index) => rows.every((row) => isNumeric(row[index])));
  const head = headers.map((header, index) => cell("th", header.replaceAll("_", " "), numericColumns[index])).join("");
  const body = rows
    .map((row) => `<tr>${row.map((value, index) => cell("td", value, numericColumns[index])).join("")}</tr>`)
    .join("");
  return `<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

function renderAnswer(value) {
  const text = String(value || "").trim();
  if (!text) {
    answerBox.innerHTML = '<p class="empty-note">No answer returned.</p>';
    return;
  }
  answerBox.innerHTML = text
    .split(/\n{2,}/)
    .map((block) => {
      const lines = block.trim().replace(/\|\s+\|/g, "|\n|").split("\n").map((line) => line.trim()).filter(Boolean);
      const table = renderMarkdownTable(lines);
      if (table) {
        return table;
      }
      if (lines.every((line) => line.startsWith("- "))) {
        return `<ul>${lines.map((line) => `<li>${renderInlineMarkdown(line.slice(2))}</li>`).join("")}</ul>`;
      }
      return `<p>${renderInlineMarkdown(lines.join(" "))}</p>`;
    })
    .join("");
}

// Data tab: the rows the SQL actually returned, sortable by any column.

function formatValue(column, value) {
  if (value === null || value === undefined) {
    return "—";
  }
  if (typeof value === "number" && !RAW_NUMBER_COLUMNS.test(column)) {
    return value.toLocaleString(undefined, { maximumFractionDigits: 3 });
  }
  return String(value);
}

// The column the query ranks by, when it is one of the returned columns.
function orderByColumn(sql, columns) {
  const match = /ORDER\s+BY\s+([\w."]+)/i.exec(sql || "");
  const name = match?.[1].split(".").pop().replaceAll('"', "");
  return columns.includes(name) ? name : null;
}

function renderDataTable(columns, rows, sort = null, barColumn = null) {
  if (!rows.length) {
    dataTable.innerHTML = '<p class="empty-note">The query returned no rows.</p>';
    return;
  }
  const numeric = columns.filter((column) =>
    rows.every((row) => row[column] === null || typeof row[column] === "number")
  );
  const sorted = sort ? sortRows(rows, sort) : rows;
  // Bars on the ranking column show relative size at a glance.
  if (rows.length < 2 || !numeric.includes(barColumn)) {
    barColumn = null;
  }
  const barMax = barColumn ? Math.max(...rows.map((row) => Math.abs(row[barColumn] || 0))) : 0;

  const head = columns
    .map((column) => {
      const ariaSort = sort?.column === column ? ` aria-sort="${sort.direction}"` : "";
      const arrow = sort?.column === column ? (sort.direction === "ascending" ? " ↑" : " ↓") : "";
      const cls = numeric.includes(column) ? ' class="num"' : "";
      return `<th${cls}${ariaSort}><button type="button" data-column="${escapeHtml(column)}">${escapeHtml(column.replaceAll("_", " "))}${arrow}</button></th>`;
    })
    .join("");
  const body = sorted
    .map((row, index) => {
      const cells = columns
        .map((column) => {
          const text = escapeHtml(formatValue(column, row[column]));
          if (column === barColumn && barMax > 0) {
            const width = (Math.abs(row[column] || 0) / barMax) * 100;
            return `<td class="num bar-cell"><span class="bar" style="width:${width.toFixed(1)}%"></span><span>${text}</span></td>`;
          }
          return `<td${numeric.includes(column) ? ' class="num"' : ""}>${text}</td>`;
        })
        .join("");
      return `<tr><td class="rank">${index + 1}</td>${cells}</tr>`;
    })
    .join("");

  dataTable.innerHTML = `<table><thead><tr><th class="rank">#</th>${head}</tr></thead><tbody>${body}</tbody></table>`;
  dataTable.querySelectorAll("th button").forEach((button) => {
    button.addEventListener("click", () => {
      const column = button.dataset.column;
      const direction = sort?.column === column && sort.direction === "descending" ? "ascending" : "descending";
      renderDataTable(columns, rows, { column, direction }, barColumn);
    });
  });
}

function sortRows(rows, { column, direction }) {
  const factor = direction === "ascending" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const left = a[column];
    const right = b[column];
    if (left === right) return 0;
    if (left === null || left === undefined) return 1;
    if (right === null || right === undefined) return -1;
    return (typeof left === "number" ? left - right : String(left).localeCompare(String(right))) * factor;
  });
}

function highlightSql(sql) {
  return escapeHtml(sql).replace(SQL_KEYWORDS, '<span class="sql-keyword">$1</span>');
}

function setGrounding(analytics) {
  const rows = Array.isArray(analytics?.rows) ? analytics.rows : [];
  if (analytics?.is_valid === true) {
    badge.textContent = "From the data";
    badge.className = "badge metrics";
    const limited = analytics.row_limit && rows.length >= analytics.row_limit ? ` (limit ${analytics.row_limit})` : "";
    groundingDetail.textContent = rows.length
      ? `Answered from ${rows.length} row${rows.length === 1 ? "" : "s"} of local NFL data${limited}.`
      : "The query ran but returned no rows.";
  } else if (analytics?.is_valid === false) {
    badge.textContent = "Query failed";
    badge.className = "badge clarify";
    groundingDetail.textContent = analytics.validation_reason || "The generated query could not be used.";
  } else {
    badge.textContent = "No data used";
    badge.className = "badge";
    groundingDetail.textContent = "This question was answered without querying the local data.";
  }
}

function selectTab(name) {
  document.querySelectorAll(".tab").forEach((tab) => tab.setAttribute("aria-selected", String(tab.dataset.tab === name)));
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    panel.hidden = panel.dataset.panel !== name;
  });
}

function renderResult(data) {
  const analytics = data.analytics || {};
  const rows = Array.isArray(analytics.rows) ? analytics.rows : [];
  renderAnswer(data.answer);
  setGrounding(analytics.is_valid === undefined || analytics.is_valid === null ? null : analytics);
  const columns = analytics.columns || [];
  renderDataTable(columns, rows, null, orderByColumn(analytics.sql, columns));
  rowCount.textContent = analytics.sql ? String(rows.length) : "";
  sqlBox.innerHTML = analytics.sql ? highlightSql(analytics.sql) : "No SQL was generated for this question.";
  rawBox.textContent = JSON.stringify(data, null, 2);
  selectTab("answer");
  resultBody.hidden = false;
}

// Recent questions live in this browser only.

function loadHistory() {
  try {
    return JSON.parse(localStorage.getItem(HISTORY_KEY)) || [];
  } catch {
    return [];
  }
}

function saveHistory(question) {
  const history = [question, ...loadHistory().filter((item) => item !== question)].slice(0, HISTORY_LIMIT);
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
  } catch {
    // Storage can be unavailable (private mode); history is a convenience only.
  }
  renderChips($("#recent"), history);
}

function renderChips(container, questions) {
  container.innerHTML = "";
  questions.forEach((item) => {
    const [label, question] = Array.isArray(item) ? item : [item, item];
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "chip";
    chip.textContent = label;
    chip.title = question;
    chip.addEventListener("click", () => {
      questionInput.value = question;
      resizeInput();
      form.requestSubmit();
    });
    container.append(chip);
  });
  if (container.id === "recent") {
    $("#recent-group").hidden = questions.length === 0;
  }
}

// Grow with the text; scroll only once the CSS max-height is reached.
function resizeInput() {
  questionInput.style.height = "auto";
  const borders = questionInput.offsetHeight - questionInput.clientHeight;
  const height = questionInput.scrollHeight + borders;
  const maxHeight = parseFloat(getComputedStyle(questionInput).maxHeight);
  questionInput.style.height = `${Math.min(height, maxHeight)}px`;
  questionInput.style.overflowY = height > maxHeight ? "auto" : "hidden";
}

function setLoading(isLoading) {
  askButton.disabled = isLoading;
  loading.hidden = !isLoading;
  clearInterval(timer);
  if (isLoading) {
    const started = performance.now();
    elapsed.textContent = "0.0";
    timer = setInterval(() => {
      elapsed.textContent = ((performance.now() - started) / 1000).toFixed(1);
    }, 100);
  }
}

async function askQuestion(payload) {
  const response = await fetch("/ask", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = data.detail || {};
    throw new Error(detail.error || (typeof detail === "string" ? detail : `Request failed with status ${response.status}`));
  }
  return data;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const question = questionInput.value.trim();
  if (!question || askButton.disabled) {
    return;
  }

  result.hidden = false;
  resultBody.hidden = true;
  errorBox.hidden = true;
  badge.textContent = "";
  $("#result-question").textContent = question;
  setLoading(true);
  saveHistory(question);

  try {
    renderResult(await askQuestion({ question, provider: modelSelect.value }));
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.hidden = false;
  } finally {
    setLoading(false);
  }
});

questionInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    form.requestSubmit();
  }
});
questionInput.addEventListener("input", resizeInput);

document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => selectTab(tab.dataset.tab));
});

$("#copy-sql").addEventListener("click", async (event) => {
  try {
    await navigator.clipboard.writeText(sqlBox.textContent);
    event.target.textContent = "Copied";
  } catch {
    event.target.textContent = "Copy failed";
  }
  setTimeout(() => (event.target.textContent = "Copy"), 1500);
});

function setSettingsOpen(open) {
  settingsMenu.hidden = !open;
  settingsButton.setAttribute("aria-expanded", String(open));
}

settingsButton.addEventListener("click", () => setSettingsOpen(settingsMenu.hidden));
document.addEventListener("click", (event) => {
  if (!event.target.closest(".settings")) setSettingsOpen(false);
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") setSettingsOpen(false);
});

$("#clear-history").addEventListener("click", () => {
  try {
    localStorage.removeItem(HISTORY_KEY);
  } catch {
    // Nothing to clear when storage is unavailable.
  }
  renderChips($("#recent"), []);
});

renderChips($("#examples"), EXAMPLES);
renderChips($("#recent"), loadHistory());
resizeInput();
questionInput.focus();
