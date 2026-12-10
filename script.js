//*************************************************
// Shared setup: data files and categories
//*************************************************
// Data files are written by prep_data.py. d3.csv needs a local server:
//   python -m http.server 8000   then open http://localhost:8000
const DATA_FILES = {
  counts: "data/outcome_counts.csv",      // model, cell_line, sequence, category, outcome, count
  examples: "data/outcome_examples.csv",  // same keys + frame, cell, expected, predicted
  errors: "data/error_points.csv",        // one row per wrong link: same keys + moved_px, how_wrong_px
};
const MAX_EXAMPLES = 25; // must match MAX_EXAMPLES in prep_data.py

const MODELS = ["LAP", "Trackastra", "LineageMapper"];
// One color per model, shared by the bar chart and the error scatter.
const MODEL_COLORS = { LAP: "#78a994", LineageMapper: "#d79a80", Trackastra: "#8e9fbd" };
const ROWS = ["Moving", "New daughter", "Entered frame"];
const ALL_COLS = ["Correct", "Wrong cell", "Missed link", "False division", "Wrongly joined"];
const POSSIBLE = {
  "Moving": ["Correct", "Wrong cell", "Missed link", "False division"],
  "New daughter": ["Correct", "Wrongly joined"],
  "Entered frame": ["Correct", "Wrongly joined"],
};

//read csv
Promise.all([DATA_FILES.counts, DATA_FILES.examples, DATA_FILES.errors].map(f => d3.csv(f, d3.autoType)))
  .then(([counts, examples, errorPoints]) => {
    const data = buildMatrixData(counts, examples);
    const updateScatter = drawErrorScatter(errorPoints);
    drawMatrix(data, updateScatter);   // the matrix's filter bar also drives the scatter
    drawBarChart(counts);        // teammate section below
  })
  .catch(err => {
    console.error(err);
    d3.select("#load-error").property("hidden", false)
      .text("Could not load the data files. Start a local server in this folder " +
        "(python -m http.server 8000) and open http://localhost:8000 instead of the file directly.");
  });

/** Reshape the two CSVs into what the matrix code uses. */
function buildMatrixData(counts, examples) {
  const fldNum = s => +String(s).replace(/\D/g, "");
  const sequences = d3.groups(counts, d => d.cell_line, d => d.sequence)
    .flatMap(([line, seqs]) => seqs.map(([seq]) => [line, seq]))
    .sort((a, b) => d3.ascending(a[0], b[0]) || d3.ascending(fldNum(a[1]), fldNum(b[1])));
  const exampleMap = {};
  for (const e of examples) {
    const key = [e.model, e.cell_line, e.sequence, e.category, e.outcome].join("|");
    (exampleMap[key] ||= []).push([e.frame, e.cell, e.expected, e.predicted]);
  }
  return {
    counts: counts.map(d => [d.model, d.cell_line, d.sequence, d.category, d.outcome, d.count]),
    sequences,
    cellLines: [...new Set(counts.map(d => d.cell_line))].sort(),
    examples: exampleMap,
    maxExamples: MAX_EXAMPLES,
  };
}

//*************************************************
// Matrix svg
//*************************************************
// Outcome matrix (Use Case 2): D3 version of the Milestone 2 matplotlib prototype.
// Draws into <svg id="matrix">; controls, tooltip and example list live in index.html.
// onFilterChange(state) is called after every render so other views can follow the filter bar.
function drawMatrix(DATA, onFilterChange = () => { }) {
  // ---------------------------------------------------------------- state
  const DEFAULT_STATE = { model: "All", line: "All", seq: "All", errorsOnly: false, selected: null };
  let state = { ...DEFAULT_STATE };

  // ---------------------------------------------------------------- layout and colors
  const LABEL_W = 136;   // row labels on the left
  const TOP = 96;        // title + overall % + column labels
  const ACC_W = 54;      // row accuracy column
  const GAP = 34;        // space between matrices
  const SIZES = { all: { cw: 84, ch: 64 }, single: { cw: 132, ch: 84 } };
  const DURATION = 650;

  const GREEN = "#d6edcc";
  const GRAY = "#f0f0ee";
  const EMPTY = "#fafaf8";
  const redRamp = d3.interpolateRgb("#fdeeee", "#b31212");
  const RED_MAX_SHARE = 0.30; // 30%+ of a row = darkest red

  const fmtInt = d3.format(",d");
  const fmtPct = d3.format(".1%");
  const fmtPct0 = d3.format(".0%");

  // ---------------------------------------------------------------- data
  function filteredCounts() {
    return DATA.counts.filter(([, line, seq]) =>
      (state.line === "All" || line === state.line) &&
      (state.seq === "All" || `${line}|${seq}` === state.seq));
  }

  /** {model: {row: {col: count}}} for the current cell-line / sequence filter. */
  function aggregate() {
    const agg = {};
    for (const m of MODELS) {
      agg[m] = {};
      for (const r of ROWS) agg[m][r] = Object.fromEntries(ALL_COLS.map(c => [c, 0]));
    }
    for (const [model, , , cat, outcome, n] of filteredCounts()) agg[model][cat][outcome] += n;
    return agg;
  }

  function rowTotal(agg, m, r) {
    return d3.sum(ALL_COLS, c => agg[m][r][c]);
  }

  function cellColor(d) {
    if (!d.possible) return GRAY;
    if (!d.rowTotal) return EMPTY;
    if (d.col === "Correct") return GREEN;
    return redRamp(Math.min(1, d.share / RED_MAX_SHARE));
  }

  function textColor(d) {
    if (!d.possible || d.col === "Correct" || !d.rowTotal) return "#1d1f21";
    return Math.min(1, d.share / RED_MAX_SHARE) > 0.55 ? "#ffffff" : "#1d1f21";
  }

  // ---------------------------------------------------------------- svg skeleton
  const svg = d3.select("#matrix").attr("role", "img")
    .attr("aria-label", "Outcome matrices comparing tracking models with ground truth");
  const rowLabelLayer = svg.append("g").attr("class", "row-labels");
  const matrixLayer = svg.append("g").attr("class", "matrices");
  const tooltip = d3.select("#tooltip");

  // ---------------------------------------------------------------- render
  function render() {
    const agg = aggregate();
    const cols = state.errorsOnly ? ALL_COLS.filter(c => c !== "Correct") : ALL_COLS;
    const visible = state.model === "All" ? MODELS : [state.model];
    const { cw, ch } = state.model === "All" ? SIZES.all : SIZES.single;
    const matrixW = cols.length * cw + ACC_W;
    const width = LABEL_W + visible.length * matrixW + (visible.length - 1) * GAP + 12;
    const height = TOP + ROWS.length * ch + 16;
    const t = svg.transition().duration(DURATION).ease(d3.easeCubicInOut);

    // scale to fit the window: never wider than the natural size, shrink on narrow screens
    svg.attr("viewBox", `0 0 ${width} ${height}`)
      .style("width", "100%").style("height", "auto").style("max-width", `${width}px`);

    // ----- row labels (shared by all matrices; hover highlights the row everywhere)
    const n = r => rowTotal(agg, visible[0], r);
    rowLabelLayer.selectAll("g.row")
      .data(ROWS, d => d)
      .join(enter => {
        const g = enter.append("g").attr("class", "row")
          .attr("transform", (d, i) => `translate(${LABEL_W - 14},${TOP + i * ch + ch / 2})`);
        g.append("text").attr("class", "row-label").attr("text-anchor", "end").attr("dy", "-0.2em").text(d => d);
        g.append("text").attr("class", "row-n").attr("text-anchor", "end").attr("dy", "1.2em");
        g.on("mouseenter", (e, r) => highlightRow(r)).on("mouseleave", () => highlightRow(null));
        return g;
      })
      .call(g => g.transition(t).attr("transform", (d, i) => `translate(${LABEL_W - 14},${TOP + i * ch + ch / 2})`))
      .select(".row-n").text(d => `n = ${fmtInt(n(d))}`);

    // ----- one group per visible model
    const matrices = matrixLayer.selectAll("g.matrix")
      .data(visible, d => d)
      .join(
        enter => {
          const g = enter.append("g").attr("class", "matrix").style("opacity", 0)
            .attr("transform", (d, i) => `translate(${LABEL_W + i * (matrixW + GAP)},0)`);
          g.append("rect").attr("class", "matrix-hit").on("click", (e, m) => selectModel(m));
          g.append("text").attr("class", "matrix-title").attr("y", 22).attr("text-anchor", "middle")
            .text(d => d).on("click", (e, m) => selectModel(m));
          g.append("text").attr("class", "matrix-sub").attr("y", 40).attr("text-anchor", "middle");
          g.append("g").attr("class", "col-labels");
          g.append("g").attr("class", "cells");
          g.append("g").attr("class", "accs");
          return g;
        },
        update => update,
        exit => exit.transition(t).style("opacity", 0).remove()
      );

    matrices.transition(t).style("opacity", 1)
      .attr("transform", (d, i) => `translate(${LABEL_W + i * (matrixW + GAP)},0)`);

    matrices.select(".matrix-hit").transition(t)
      .attr("x", -6).attr("y", 0).attr("width", matrixW).attr("height", TOP + ROWS.length * ch);
    matrices.select(".matrix-title").transition(t).attr("x", cols.length * cw / 2);

    // overall % correct (always computed over every column, even in errors-only mode)
    matrices.select(".matrix-sub")
      .datum(m => {
        const total = d3.sum(ROWS, r => rowTotal(agg, m, r));
        return { v: total ? d3.sum(ROWS, r => agg[m][r].Correct) / total : NaN };
      })
      .transition(t).attr("x", cols.length * cw / 2)
      .textTween(function(d) {
        const prev = this._v ?? d.v;
        this._v = d.v;
        if (isNaN(d.v)) return () => "no data for this filter";
        const i = d3.interpolateNumber(isNaN(prev) ? d.v : prev, d.v);
        return tt => `${fmtPct(i(tt))} of decisions correct`;
      });

    // column labels
    matrices.select(".col-labels").selectAll("text.col-label")
      .data(cols, d => d)
      .join(
        enter => enter.append("text").attr("class", "col-label").attr("text-anchor", "middle")
          .attr("transform", d => `translate(${cols.indexOf(d) * cw + cw / 2},${TOP - 28 - (d.includes(" ") ? 6 : 0)})`)
          .style("opacity", 0)
          .call(txt => txt.each(function(d) {
            const words = d.split(" ");
            d3.select(this).selectAll("tspan").data(words).join("tspan")
              .attr("x", 0).attr("dy", (w, k) => (k ? "1.15em" : 0)).text(w => w);
          })),
        update => update,
        exit => exit.transition(t).style("opacity", 0).remove()
      )
      .transition(t).style("opacity", 1)
      .attr("transform", (d, i) => `translate(${i * cw + cw / 2},${TOP - 28 - (d.includes(" ") ? 6 : 0)})`);

    // cells
    matrices.select(".cells").selectAll("g.cell")
      .data(m => ROWS.flatMap(r => {
        const tot = rowTotal(agg, m, r);
        return cols.map(c => ({
          key: `${r}|${c}`, model: m, row: r, col: c,
          count: agg[m][r][c], rowTotal: tot,
          share: tot ? agg[m][r][c] / tot : NaN,
          possible: POSSIBLE[r].includes(c),
        }));
      }), d => d.key)
      .join(
        enter => {
          const g = enter.append("g").attr("class", "cell").style("opacity", 0)
            .attr("transform", d => `translate(${cols.indexOf(d.col) * cw},${TOP + ROWS.indexOf(d.row) * ch})`);
          g.append("rect").attr("width", cw).attr("height", ch).attr("rx", 3).attr("fill", cellColor);
          g.append("text").attr("class", "count").attr("text-anchor", "middle");
          g.append("text").attr("class", "pct").attr("text-anchor", "middle");
          g.on("mouseenter", showTooltip).on("mousemove", moveTooltip).on("mouseleave", hideTooltip)
            .on("click", (e, d) => { e.stopPropagation(); selectCell(d); });
          return g;
        },
        update => update,
        exit => exit.transition(t).style("opacity", 0).remove()
      )
      .classed("clickable", d => d.possible && d.count > 0)
      .classed("selected", d => isSelected(d))
      .call(g => {
        g.transition(t).style("opacity", 1)
          .attr("transform", d => `translate(${cols.indexOf(d.col) * cw},${TOP + ROWS.indexOf(d.row) * ch})`);
        g.select("rect").transition(t).attr("width", cw).attr("height", ch).attr("fill", cellColor);
        g.select(".count").transition(t)
          .attr("x", cw / 2).attr("y", ch / 2 - 3).attr("fill", textColor)
          .textTween(function(d) {
            const prev = this._v ?? d.count;
            this._v = d.count;
            if (!d.possible) return () => "—";
            const i = d3.interpolateNumber(prev, d.count);
            return tt => fmtInt(Math.round(i(tt)));
          });
        g.select(".pct").transition(t)
          .attr("x", cw / 2).attr("y", ch / 2 + 13).attr("fill", textColor)
          .textTween(function(d) {
            const prev = this._v ?? d.share;
            this._v = d.share;
            if (!d.possible) return () => "";
            if (isNaN(d.share)) return () => "–";
            const i = d3.interpolateNumber(isNaN(prev) ? d.share : prev, d.share);
            return tt => fmtPct(i(tt));
          });
      });

    // row accuracy % to the right of each row
    matrices.select(".accs").selectAll("text.row-acc")
      .data(m => ROWS.map(r => {
        const tot = rowTotal(agg, m, r);
        return { row: r, v: tot ? agg[m][r].Correct / tot : NaN };
      }), d => d.row)
      .join(enter => enter.append("text").attr("class", "row-acc").attr("dy", "0.35em")
        .attr("x", cols.length * cw + 12).attr("y", (d, i) => TOP + i * ch + ch / 2))
      .transition(t)
      .attr("x", cols.length * cw + 12).attr("y", (d, i) => TOP + i * ch + ch / 2)
      .textTween(function(d) {
        const prev = this._v ?? d.v;
        this._v = d.v;
        if (isNaN(d.v)) return () => "–";
        const i = d3.interpolateNumber(isNaN(prev) ? d.v : prev, d.v);
        return tt => fmtPct0(i(tt));
      });

    // drop a selected cell that is no longer on screen
    if (state.selected && (!visible.includes(state.selected.model) || !cols.includes(state.selected.col))) {
      state.selected = null;
    }
    renderExamples(agg);
    onFilterChange({ model: state.model, line: state.line, seq: state.seq });
  }

  // ---------------------------------------------------------------- interactions
  function selectModel(m) {
    state.model = state.model === m ? "All" : m;   // clicking the focused model again returns to all
    d3.select("#model-select").property("value", state.model);
    render();
  }

  function isSelected(d) {
    const s = state.selected;
    return !!s && s.model === d.model && s.row === d.row && s.col === d.col;
  }

  function selectCell(d) {
    if (!d.possible || d.count === 0) return;
    state.selected = { model: d.model, row: d.row, col: d.col };
    hideTooltip();
    matrixLayer.selectAll("g.cell").classed("selected", isSelected);
    renderExamples(aggregate());
    document.getElementById("examples").scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function highlightRow(r) {
    matrixLayer.selectAll("g.cell")
      .classed("dimmed", d => r !== null && d.row !== r)
      .classed("row-hl", d => r !== null && d.row === r && d.possible);
    matrixLayer.selectAll("text.row-acc").classed("dimmed", d => r !== null && d.row !== r);
    rowLabelLayer.selectAll("g.row").classed("dimmed", d => r !== null && d !== r);
  }

  function showTooltip(e, d) {
    let html;
    if (!d.possible) {
      html = `<strong>${d.model}</strong><br>${d.row} → ${d.col}<br>Not possible for this situation`;
    } else {
      html = `<strong>${d.model}</strong><br>Situation: ${d.row}<br>Outcome: ${d.col}<br>` +
        `Count: ${fmtInt(d.count)} of ${fmtInt(d.rowTotal)}<br>` +
        `Share of row: ${isNaN(d.share) ? "–" : fmtPct(d.share)}` +
        (d.count > 0 ? "<br><em>Click to list example cases</em>" : "");
    }
    tooltip.html(html).style("opacity", 1);
    moveTooltip(e);
  }

  function moveTooltip(e) {
    const pad = 14;
    const node = tooltip.node();
    const x = Math.min(e.clientX + pad, window.innerWidth - node.offsetWidth - 8);
    const y = Math.min(e.clientY + pad, window.innerHeight - node.offsetHeight - 8);
    tooltip.style("left", `${x}px`).style("top", `${y}px`);
  }

  function hideTooltip() { tooltip.style("opacity", 0); }

  // ---------------------------------------------------------------- example list (details on demand)
  function renderExamples(agg) {
    const panel = d3.select("#examples");
    const s = state.selected;
    if (!s) { panel.property("hidden", true); return; }

    const seqs = DATA.sequences.filter(([line, seq]) =>
      (state.line === "All" || line === state.line) &&
      (state.seq === "All" || `${line}|${seq}` === state.seq));
    const rows = seqs.flatMap(([line, seq]) =>
      (DATA.examples[[s.model, line, seq, s.row, s.col].join("|")] || [])
        .map(([frame, cell, expected, predicted]) => ({ line, seq, frame, cell, expected, predicted })));
    const total = agg[s.model][s.row][s.col];

    panel.property("hidden", false);
    d3.select("#examples-title").text(`${s.model} · ${s.row} → ${s.col}`);
    d3.select("#examples-note").text(
      `${fmtInt(total)} cases match the current filters. Showing ${fmtInt(rows.length)} examples ` +
      `(up to ${DATA.maxExamples} per sequence, earliest frames first).`);

    d3.select("#examples-body").selectAll("tr")
      .data(rows)
      .join("tr")
      .html(d => `<td>${d.line}</td><td>${d.seq}</td><td>${d.frame}</td><td>${d.cell}</td>` +
        `<td>${d.expected}</td><td class="${s.col === "Correct" ? "" : "bad"}">${d.predicted}</td>`);
  }

  // ---------------------------------------------------------------- controls
  function buildLineButtons() {
    d3.select("#line-buttons").selectAll("button")
      .data(["All", ...DATA.cellLines])
      .join("button")
      .attr("type", "button")
      .text(d => d)
      .attr("aria-pressed", d => String(d === state.line))
      .on("click", (e, line) => {
        state.line = line;
        if (state.seq !== "All" && !state.seq.startsWith(`${line}|`)) state.seq = "All";
        syncControls();
        render();
      });
  }

  function buildSeqOptions() {
    const seqs = DATA.sequences.filter(([line]) => state.line === "All" || line === state.line);
    const options = [{ value: "All", label: "All sequences" },
    ...seqs.map(([line, seq]) => ({ value: `${line}|${seq}`, label: `${line} · ${seq}` }))];
    d3.select("#seq-select").selectAll("option")
      .data(options, d => d.value)
      .join("option")
      .attr("value", d => d.value)
      .text(d => d.label);
    d3.select("#seq-select").property("value", state.seq);
  }

  function syncControls() {
    d3.select("#model-select").property("value", state.model);
    d3.select("#line-buttons").selectAll("button").attr("aria-pressed", d => String(d === state.line));
    buildSeqOptions();
    d3.select("#errors-only").property("checked", state.errorsOnly);
  }

  d3.select("#model-select").on("change", e => { state.model = e.target.value; render(); });
  d3.select("#seq-select").on("change", e => {
    state.seq = e.target.value;
    if (state.seq !== "All") state.line = state.seq.split("|")[0];  // picking a sequence also sets its cell line
    syncControls();
    render();
  });
  d3.select("#errors-only").on("change", e => { state.errorsOnly = e.target.checked; render(); });
  d3.select("#reset").on("click", () => { state = { ...DEFAULT_STATE }; syncControls(); render(); });
  d3.select("#examples-close").on("click", () => {
    state.selected = null;
    matrixLayer.selectAll("g.cell").classed("selected", false);
    d3.select("#examples").property("hidden", true);
  });

  buildLineButtons();
  syncControls();
  render();
}


//*************************************************
// barchart svg
//*************************************************
// Teammate: draw into <svg id="bar_chart">. `counts` has one row per
// model / cell_line / sequence / category / outcome with a numeric `count`,
// the same numbers as the matrix, so the two views agree.
function drawBarChart(counts) {
  const barchart_dimensions = {
    width: 650,
    height: 350,
    margin: { top: 88, bottom: 50, right: 10, left: 50 },
  };

  const svg = d3.select("#bar_chart")
    .attr("viewBox", `0 0 ${barchart_dimensions.width} ${barchart_dimensions.height}`)
    .attr("role", "group")
    .attr("aria-label", "Percentage of events correctly classified by model and cell line. Activate a bar to show or hide event details.")
    .style("width", "100%")
    .style("max-width", `${barchart_dimensions.width}px`)
    .style("height", "auto");

  const cellLines = Array.from(new Set(counts.map(d => d.cell_line)));
  const models = Array.from(new Set(counts.map(d => d.model)));
  const accuracy = d3.rollups(counts, rows => {
    const total = d3.sum(rows, d => d.count);
    const correct = d3.sum(rows, d => d.outcome === "Correct" ? d.count : 0);
    return total ? 100 * correct / total : 0;
  }, d => d.cell_line, d => d.model);
  const bars = accuracy.flatMap(([cellLine, values]) =>
    values.map(([model, percent]) => ({ cellLine, model, percent })));
  const eventAccuracy = d3.rollup(counts, rows => {
    const total = d3.sum(rows, d => d.count);
    return total ? 100 * d3.sum(rows, d => d.outcome === "Correct" ? d.count : 0) / total : null;
  }, d => d.cell_line, d => d.model, d => d.category);

  const x = d3.scaleBand().domain(cellLines)
    .range([barchart_dimensions.margin.left, barchart_dimensions.width - barchart_dimensions.margin.right])
    .padding(0.2);
  const modelX = d3.scaleBand().domain(models).range([0, x.bandwidth()]).padding(0.05);
  const y = d3.scaleLinear().domain([0, 100])
    .range([barchart_dimensions.height - barchart_dimensions.margin.bottom, barchart_dimensions.margin.top]);
  const color = d3.scaleOrdinal().domain(models).range(models.map(m => MODEL_COLORS[m]));
  const eventTypes = ["Moving", "New daughter", "Entered frame"];
  const expanded = new Set();
  const tooltip = d3.select("#tooltip");

  function moveBarTooltip(event) {
    const node = tooltip.node();
    const x = Math.max(8, Math.min(event.clientX + 14, window.innerWidth - node.offsetWidth - 8));
    const y = Math.max(8, Math.min(event.clientY + 14, window.innerHeight - node.offsetHeight - 8));
    tooltip.style("left", `${x}px`).style("top", `${y}px`);
  }

  function showBarTooltip(event, d) {
    tooltip.html("");
    tooltip.append("strong").text(d.model);
    tooltip.append("div").text(`Cell line: ${d.cellLine}`);
    if (d.eventType) tooltip.append("div").text(`Event: ${d.eventType}`);
    tooltip.append("div").text(d.percent === null ? "No data" : `${d.percent.toFixed(1)}% correct`);
    tooltip.append("em").text(d.eventType ? "Click to collapse to overview" : "Click to expand event details");
    tooltip.style("opacity", 1);
    moveBarTooltip(event);
  }

  // Patterns retain the model color while distinguishing the event categories.
  const defs = svg.append("defs");
  function addPattern(id, background, eventType) {
    const pattern = defs.append("pattern").attr("id", id)
      .attr("patternUnits", "userSpaceOnUse").attr("width", 6).attr("height", 6);
    pattern.append("rect").attr("width", 6).attr("height", 6).attr("fill", background);
    if (eventType === "New daughter") {
      pattern.append("circle").attr("cx", 3).attr("cy", 3).attr("r", 1).attr("fill", "#303638");
    } else if (eventType === "Entered frame") {
      pattern.append("path").attr("d", "M-1,1 l2,-2 M0,6 l6,-6 M5,7 l2,-2")
        .attr("stroke", "#303638").attr("stroke-width", 0.8);
    }
  }
  models.forEach((model, i) => eventTypes.forEach((eventType, j) =>
    addPattern(`bar-pattern-${i}-${j}`, color(model), eventType)));
  eventTypes.forEach((eventType, i) => addPattern(`bar-key-${i}`, "#f0f0ee", eventType));

  svg.append("g")
    .attr("transform", `translate(0,${barchart_dimensions.height - barchart_dimensions.margin.bottom})`)
    .call(d3.axisBottom(x));
  svg.append("g")
    .attr("transform", `translate(${barchart_dimensions.margin.left},0)`)
    .call(d3.axisLeft(y).tickValues([]));

  const barLayer = svg.append("g");
  function renderBars() {
    const visibleBars = bars.flatMap(bar => {
      const key = `${bar.cellLine}|${bar.model}`;
      if (!expanded.has(key)) return [{ ...bar, key, eventType: null }];
      return eventTypes.map((eventType, i) => ({
        ...bar, key, eventType, eventIndex: i,
        percent: eventAccuracy.get(bar.cellLine)?.get(bar.model)?.get(eventType) ?? null,
      }));
    });
    const selection = barLayer.selectAll(".accuracy-bar")
      .data(visibleBars, d => `${d.key}|${d.eventType || "overall"}`)
      .join("rect")
      .attr("class", "accuracy-bar")
      .attr("x", d => x(d.cellLine) + modelX(d.model) + (d.eventType ? d.eventIndex * modelX.bandwidth() / 3 : 0))
      .attr("y", d => y(d.percent ?? 0))
      .attr("width", d => modelX.bandwidth() / (d.eventType ? 3 : 1))
      .attr("height", d => y(0) - y(d.percent ?? 0))
      .style("fill", d => d.eventType ? `url(#bar-pattern-${models.indexOf(d.model)}-${d.eventIndex})` : color(d.model))
      .style("cursor", "pointer")
      .attr("tabindex", 0)
      .attr("role", "button")
      .attr("aria-label", d => `${d.cellLine}, ${d.model}, ${d.eventType || "overall"}: ${d.percent === null ? "no data" : d.percent.toFixed(1) + "% correct"}. ${d.eventType ? "Collapse" : "Expand"} event details.`)
      .on("mouseover", function(event, d) {
        d3.select(this).style("stroke", "black").style("stroke-width", 2);
        showBarTooltip(event, d);
      })
      .on("mousemove", moveBarTooltip)
      .on("mouseout", function() {
        d3.select(this).style("stroke", null).style("stroke-width", null);
        tooltip.style("opacity", 0);
      })
      .on("click", (event, d) => toggleBar(d))
      .on("keydown", (event, d) => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); toggleBar(d); }
      });

    // Expanded bars are narrow, so rotate their labels to keep each value readable.
    barLayer.selectAll(".accuracy-label")
      .data(visibleBars, d => `${d.key}|${d.eventType || "overall"}`)
      .join("text")
      .attr("class", "accuracy-label")
      .attr("transform", d => {
        const width = modelX.bandwidth() / (d.eventType ? 3 : 1);
        const center = x(d.cellLine) + modelX(d.model) + (d.eventType ? d.eventIndex * width : 0) + width / 2;
        return `translate(${center},${y(d.percent ?? 0) - 4})${d.eventType ? " rotate(-90)" : ""}`;
      })
      .attr("text-anchor", d => d.eventType ? "start" : "middle")
      .attr("dominant-baseline", d => d.eventType ? "central" : "auto")
      .attr("aria-hidden", "true")
      .style("font-size", d => d.eventType ? "8px" : "9px")
      .style("fill", "#3d4145")
      .style("pointer-events", "none")
      .text(d => d.percent === null ? "–" : `${d.percent.toFixed(1)}%`);
  }
  function toggleBar(d) {
    tooltip.style("opacity", 0);
    if (expanded.has(d.key)) expanded.delete(d.key);
    else expanded.add(d.key);
    renderBars();
    eventLegendGroup.attr("aria-hidden", expanded.size ? "false" : "true")
      .interrupt().transition().duration(250).style("opacity", expanded.size ? 1 : 0);
  }
  renderBars();

  const legendGroup = svg.append("g").attr("class", "bar-legend-group");
  const legend = legendGroup.selectAll(".bar-legend")
    .data(models)
    .join("g")
    .attr("class", "bar-legend");
  legend.append("rect").attr("width", 12).attr("height", 12).style("fill", d => color(d));
  legend.append("text").attr("x", 18).attr("y", 10).text(d => d);

  // Measure each label so the legend has even gaps and is centered over the plot.
  let legendWidth = 0;
  const legendGap = 20;
  legend.each(function() {
    d3.select(this).attr("transform", `translate(${legendWidth},0)`);
    legendWidth += this.getBBox().width + legendGap;
  });
  if (models.length) legendWidth -= legendGap;
  const plotCenter = (barchart_dimensions.margin.left + barchart_dimensions.width - barchart_dimensions.margin.right) / 2;
  legendGroup.attr("transform", `translate(${plotCenter - legendWidth / 2},10)`);

  const eventLegendGroup = svg.append("g").attr("class", "bar-legend-group event-legend")
    .attr("aria-hidden", "true").style("opacity", 0).style("pointer-events", "none");
  const eventLegend = eventLegendGroup.selectAll(".bar-legend")
    .data(eventTypes).join("g").attr("class", "bar-legend");
  eventLegend.append("rect").attr("width", 12).attr("height", 12)
    .attr("fill", (d, i) => `url(#bar-key-${i})`).attr("stroke", "#9b9e9b");
  eventLegend.append("text").attr("x", 18).attr("y", 10).text(d => d);
  let eventLegendWidth = 0;
  eventLegend.each(function() {
    d3.select(this).attr("transform", `translate(${eventLegendWidth},0)`);
    eventLegendWidth += this.getBBox().width + legendGap;
  });
  eventLegendWidth -= legendGap;
  eventLegendGroup.attr("transform", `translate(${plotCenter - eventLegendWidth / 2},30)`);
}


//*************************************************
// Error scatter svg
//*************************************************
// Vis 3: one dot per wrong link. x = how far the cell actually moved,
// y = distance from the cell the model chose to the correct one. Color = model, shape = situation.
// Returns update(filter) with filter = { model, line, seq } from the matrix's filter bar.
function drawErrorScatter(points) {
  const W = 650, H = 380;
  const M = { top: 34, right: 16, bottom: 46, left: 58 };

  const SHAPES = { "Moving": d3.symbolCircle, "New daughter": d3.symbolTriangle, "Entered frame": d3.symbolSquare };
  const LABELS = { "Moving": "Wrong cell", "New daughter": "New daughter joined", "Entered frame": "Entered cell joined" };
  const fmtInt = d3.format(",d");
  const fmtPx = d3.format(".1f");

  const svg = d3.select("#error_scatter")
    .attr("viewBox", `0 0 ${W} ${H}`)
    .attr("role", "img")
    .attr("aria-label", "Scatter of wrong links: how far the cell moved against how far the chosen cell was from the correct one")
    .style("width", "100%").style("max-width", `${W}px`).style("height", "auto");

  // Axes are fixed for every filter (set from all errors) so dots don't jump when the filter changes.
  // Two ranges: the full data, or cut at the 99.5th percentile when "Hide outliers" is checked.
  const CUTOFF = 0.995;
  const FULL = { x: d3.max(points, d => d.moved_px), y: d3.max(points, d => d.how_wrong_px) };
  const TRIM = {
    x: d3.quantile(points, CUTOFF, d => d.moved_px),
    y: d3.quantile(points, CUTOFF, d => d.how_wrong_px),
  };
  const x = d3.scaleLinear().range([M.left, W - M.right]);
  const y = d3.scaleLinear().range([H - M.bottom, M.top]);
  const isOutlier = d => d.moved_px > TRIM.x || d.how_wrong_px > TRIM.y;

  const xGrid = svg.append("g").attr("class", "grid").attr("transform", `translate(0,${H - M.bottom})`);
  const yGrid = svg.append("g").attr("class", "grid").attr("transform", `translate(${M.left},0)`);
  const xAxis = svg.append("g").attr("transform", `translate(0,${H - M.bottom})`);
  const yAxis = svg.append("g").attr("transform", `translate(${M.left},0)`);
  svg.append("text").attr("class", "axis-label").attr("text-anchor", "middle")
    .attr("x", (M.left + W - M.right) / 2).attr("y", H - 8)
    .text("Distance the cell actually moved (px per frame)");
  svg.append("text").attr("class", "axis-label").attr("text-anchor", "middle")
    .attr("transform", `translate(16,${(M.top + H - M.bottom) / 2}) rotate(-90)`)
    .text("Distance from chosen cell to correct cell (px)");

  // Shape legend, doubling as the error-type filter: click a label to turn that type off, click again to
  // turn it back on, so any combination of types can be shown. (Model colors are in the count line above.)
  const hiddenTypes = new Set();  // categories turned off ("Moving" / "New daughter" / "Entered frame")
  const legend = svg.append("g").attr("class", "scatter-legend").attr("transform", `translate(${M.left},12)`);
  let lx = 0;
  for (const [cat, label] of Object.entries(LABELS)) {
    const g = legend.append("g").datum(cat).attr("class", "legend-item")
      .attr("transform", `translate(${lx},0)`)
      .attr("tabindex", 0).attr("role", "button")
      .attr("aria-label", `${label} errors: click to hide or show`)
      .attr("aria-pressed", "true")
      .on("click", () => toggleType(cat))
      .on("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggleType(cat); } });
    g.append("path").attr("d", d3.symbol(SHAPES[cat], 60)()).attr("transform", "translate(6,0)").attr("fill", "#5b5f63");
    g.append("text").attr("x", 16).attr("dy", "0.35em").text(label);
    const box = g.node().getBBox();
    g.insert("rect", ":first-child").attr("class", "legend-hit")   // bigger click target
      .attr("x", box.x - 4).attr("y", box.y - 4).attr("width", box.width + 8).attr("height", box.height + 8);
    lx += box.width + 20;
  }

  function toggleType(cat) {
    if (hiddenTypes.has(cat)) hiddenTypes.delete(cat);
    else hiddenTypes.add(cat);
    refreshTypes();
  }

  function refreshTypes() {
    legend.selectAll(".legend-item")
      .classed("dimmed", d => hiddenTypes.has(d))
      .attr("aria-pressed", d => String(!hiddenTypes.has(d)));
    update();
  }

  // The matrix's Reset button also turns every error type back on (namespaced so the matrix's own handler stays).
  d3.select("#reset").on("click.scatter", () => { hiddenTypes.clear(); refreshTypes(); });

  const dotLayer = svg.append("g");
  const tooltip = d3.select("#tooltip");

  function moveTooltip(e) {
    const node = tooltip.node();
    tooltip.style("left", `${Math.min(e.clientX + 14, window.innerWidth - node.offsetWidth - 8)}px`)
      .style("top", `${Math.min(e.clientY + 14, window.innerHeight - node.offsetHeight - 8)}px`);
  }

  function showTooltip(e, d) {
    tooltip.html("");
    tooltip.append("strong").text(`${d.model} · ${LABELS[d.category]}`);
    tooltip.append("div").text(`${d.cell_line} · ${d.sequence} · frame ${d.frame}`);
    tooltip.append("div").text(`Cell ${d.cell}`);
    tooltip.append("div").text(`Expected: ${d.expected}`);
    tooltip.append("div").text(`Predicted: ${d.predicted}`);
    tooltip.append("div").text(`Moved ${fmtPx(d.moved_px)} px · off by ${fmtPx(d.how_wrong_px)} px`);
    tooltip.style("opacity", 1);
    moveTooltip(e);
  }

  // Dot size and transparency adapt to how many dots are shown (same steps as error_scatter.ipynb):
  // thousands of small, faint dots unfiltered; bigger, solid dots once the selection thins out.
  // size = symbol area in px^2 (toned down from the notebook so the steps are gentler); triangles and
  // squares get 1.3x the area so they read as big as the circles.
  function dotStyle(n) {
    if (n > 3000) return { size: 14, opacity: 0.35 };
    if (n > 500) return { size: 22, opacity: 0.5 };
    return { size: 32, opacity: 0.7 };
  }

  let filter = { model: "All", line: "All", seq: "All" };
  const outlierBox = d3.select("#scatter-outliers").on("change", () => update(filter));

  function update(newFilter = filter) {
    filter = newFilter;
    const { model, line, seq } = filter;
    const hideOutliers = outlierBox.property("checked");
    const matching = points.filter(d =>
      (model === "All" || d.model === model) &&
      (line === "All" || d.cell_line === line) &&
      (seq === "All" || `${d.cell_line}|${d.sequence}` === seq) &&
      !hiddenTypes.has(d.category));
    const shown = hideOutliers ? matching.filter(d => !isOutlier(d)) : matching;
    const nHidden = matching.length - shown.length;

    const ext = hideOutliers ? TRIM : FULL;
    x.domain([0, ext.x]).nice();
    y.domain([0, ext.y]).nice();
    xGrid.call(d3.axisBottom(x).tickSize(-(H - M.top - M.bottom)).tickFormat(""));
    yGrid.call(d3.axisLeft(y).tickSize(-(W - M.left - M.right)).tickFormat(""));
    xAxis.call(d3.axisBottom(x));
    yAxis.call(d3.axisLeft(y));

    // count line: "LAP 312 · Trackastra 1,045 · LineageMapper 590", names in model color
    const counts = d3.rollup(shown, v => v.length, d => d.model);
    const countLine = d3.select("#scatter-counts").html("");
    const present = Object.keys(MODEL_COLORS).filter(m => counts.has(m));  // bar chart's model order
    if (!present.length) countLine.text("No wrong links match the current filters.");
    present.forEach((m, i) => {
      if (i) countLine.append("span").text("  ·  ");
      countLine.append("strong").style("color", MODEL_COLORS[m]).text(m);
      countLine.append("span").text(` ${fmtInt(counts.get(m))}`);
    });
    if (hideOutliers && nHidden) {
      countLine.append("span").attr("class", "hidden-note")
        .text(`  (${fmtInt(nHidden)} outliers beyond the 99.5th percentile hidden)`);
    }

    const { size, opacity } = dotStyle(shown.length);
    dotLayer.selectAll("path.dot")
      .data(shown, d => d.case_id)
      .join(enter => enter.append("path").attr("class", "dot")
        .attr("fill", d => MODEL_COLORS[d.model])
        .on("mouseenter", showTooltip)
        .on("mousemove", moveTooltip)
        .on("mouseleave", () => tooltip.style("opacity", 0)))
      .attr("d", d => d3.symbol(SHAPES[d.category], d.category === "Moving" ? size : size * 1.3)())
      .attr("fill-opacity", opacity)
      .attr("transform", d => `translate(${x(d.moved_px)},${y(d.how_wrong_px)})`);  // rescale with the axes
  }

  update();
  return update;
}
