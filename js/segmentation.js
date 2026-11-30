(function() {
  const CONV = JSON.parse(document.getElementById('conv-data').textContent);
  const LAYER_DEFS = {
    tu:   { short: 'TU', label: 'TU' },
    iu:   { short: 'IU', label: 'IU' },
    sent: { short: 'F',  label: 'Frasi' },
  };
  const HAS_TREES = CONV.ud_trees && Object.keys(CONV.ud_trees).length > 0;

  const UPOS_STYLE = {
    VERB:  ['#fceae8', '#a82c24'],
    AUX:   ['#fceae8', '#b84b44'],
    NOUN:  ['#e8f2f8', '#295b7a'],
    PROPN: ['#e4eef7', '#234a6b'],
    PRON:  ['#efe9f8', '#63408a'],
    DET:   ['#f2eef7', '#6c528c'],
    ADJ:   ['#eaf6ef', '#286e4c'],
    ADV:   ['#fdf3e4', '#8f5a18'],
    ADP:   ['#f1efe9', '#5d554a'],
    CCONJ: ['#f1efe9', '#5d554a'],
    SCONJ: ['#f1efe9', '#5d554a'],
    INTJ:  ['#fcf0f5', '#96385d'],
    NUM:   ['#e9f4f2', '#266f66'],
    X:     ['#f2f0ec', '#7a736a'],
  };

  const state = {
    layout: 'columns',          // 'columns' | 'linear'
    style: 'enriched',          // 'orth' | 'enriched'
    activeLayers: CONV.layers.slice(),
    showTimes: false,
    showTimeline: true,
    openTrees: new Set(),       // set of sent_ids whose inline UD SVG tree drawer is open
    showFeats: false,
    fontSize: 15,
    timelineZoom: 1,
    timelineCenter: 0.5,
    isDragging: false,
  };

  function fmtMs(ms) {
    if (ms == null || !Number.isFinite(ms) || ms < 0) return '';
    const s = Math.floor(ms / 1000);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    return h
      ? h + ':' + String(m).padStart(2, '0') + ':' + String(sec).padStart(2, '0')
      : m + ':' + String(sec).padStart(2, '0');
  }
  function fmtRange(b, e) {
    const bs = fmtMs(b), es = fmtMs(e);
    if (bs && es && bs !== es) return bs + '–' + es;
    return bs || es;
  }
  function esc(str) {
    return String(str || '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function spkClass(spk) { return CONV.colour_map[spk] || 'spk-unknown'; }
  function spanHtml(sp) {
    return state.style === 'enriched' ? (sp.jeff_html || sp.orth_html) : (sp.orth_html || sp.jeff_html);
  }
  function unitTitle(lk, uid) {
    return (CONV.unit_labels[lk] && CONV.unit_labels[lk][uid]) || uid;
  }

  // ── SVG UD Dependency Tree renderer (zero dependencies!) ──
  function renderUdTreeSvg(tree, showFeats) {
    const toks = tree.tokens;
    if (!toks || !toks.length) return '';

    const padX = 22;
    const gapX = 14;
    const widths = toks.map(t => {
      const [id, form, lemma, upos, head, deprel, feats, tuId, extNote] = t;
      const lens = [form.length * 8.2, lemma.length * 7, upos.length * 7.2, (extNote || '').length * 6.5];
      if (showFeats && feats) {
        feats.split('|').forEach(f => lens.push(f.length * 5.6));
      }
      return Math.max(54, Math.min(165, Math.ceil(Math.max(...lens) + 22)));
    });

    const centers = [];
    const lefts = [];
    let curX = padX;
    for (let i = 0; i < toks.length; i++) {
      lefts.push(curX);
      centers.push(curX + widths[i] / 2);
      curX += widths[i] + gapX;
    }
    const totalW = Math.max(curX - gapX + padX, 240);

    // Build dependency arcs & assign non-overlapping height tiers
    const idxById = {};
    toks.forEach((t, i) => { idxById[t[0]] = i; });

    const arcs = [];
    let rootIdx = -1;
    let hasCross = false;
    toks.forEach((t, i) => {
      const [id, form, lemma, upos, head, deprel, feats, tuId, extNote, cross] = t;
      if (cross) hasCross = true;
      if (head === 0) {
        rootIdx = i;
      } else if (idxById[head] != null) {
        const hi = idxById[head];
        arcs.push({ headIdx: hi, depIdx: i, lo: Math.min(hi, i), hi: Math.max(hi, i), deprel, id, head });
      }
    });

    arcs.sort((a, b) => (a.hi - a.lo) - (b.hi - b.lo) || a.lo - b.lo);
    const levels = [];
    arcs.forEach(arc => {
      let lv = 0;
      while (true) {
        if (!levels[lv]) levels[lv] = [];
        const clash = levels[lv].some(o => Math.max(o.lo, arc.lo) < Math.min(o.hi, arc.hi));
        if (!clash) {
          levels[lv].push(arc);
          arc.level = lv + 1;
          break;
        }
        lv++;
      }
    });

    // Check multi-TU sections
    const tuSections = [];
    toks.forEach((t, i) => {
      const tuId = t[7] || '';
      if (!tuSections.length || tuSections[tuSections.length - 1].tuId !== tuId) {
        tuSections.push({ tuId, start: i, end: i });
      } else {
        tuSections[tuSections.length - 1].end = i;
      }
    });
    const isMultiTu = tuSections.filter(s => s.tuId).length > 1;

    const maxLevel = levels.length;
    const topMargin = (isMultiTu ? 22 : 10) + (hasCross ? 24 : 0) + 22;
    const arcAreaH = Math.max(38, maxLevel * 25 + 24);
    const yBase = topMargin + arcAreaH;

    // Max feats lines
    const maxFeatLines = showFeats
      ? Math.max(0, ...toks.map(t => (t[6] ? t[6].split('|').length : 0)))
      : 0;
    const hasMwt = tree.mwts && tree.mwts.length > 0;
    const cardH = 62 + (maxFeatLines ? maxFeatLines * 12 + 6 : 0);
    const mwtH = hasMwt ? 24 : 0;
    const totalH = yBase + 8 + cardH + mwtH + 10;

    const svgParts = [];
    svgParts.push(`<svg class="ud-svg" width="${totalW}" height="${totalH}" viewBox="0 0 ${totalW} ${totalH}">`);

    // Multi-TU vertical dashed dividers
    if (isMultiTu) {
      tuSections.forEach((sec, si) => {
        if (si > 0) {
          const xDiv = (lefts[sec.start] + (lefts[sec.start - 1] + widths[sec.start - 1])) / 2;
          svgParts.push(`<line class="ud-tu-div" x1="${xDiv}" y1="6" x2="${xDiv}" y2="${yBase + cardH + 6}" />`);
        }
        if (sec.tuId) {
          const xMid = (lefts[sec.start] + lefts[sec.end] + widths[sec.end]) / 2;
          svgParts.push(`<text class="ud-tu-lbl" x="${xMid}" y="15">TU ${esc(sec.tuId)}</text>`);
        }
      });
    }

    // Root vertical arrow
    if (rootIdx >= 0) {
      const xr = centers[rootIdx];
      const yTop = isMultiTu ? 24 : 12;
      svgParts.push(
        `<g class="ud-edge" data-head="0" data-dep="${toks[rootIdx][0]}">` +
          `<line class="ud-arc arc-root" x1="${xr}" y1="${yTop + 13}" x2="${xr}" y2="${yBase - 2}" />` +
          `<polygon class="ud-arrow arc-root" points="${xr - 4},${yBase - 8} ${xr},${yBase} ${xr + 4},${yBase - 8}" />` +
          `<rect class="ud-deprel-bg" x="${xr - 18}" y="${yTop}" width="36" height="14" rx="4" />` +
          `<text class="ud-deprel arc-root" x="${xr}" y="${yTop + 10.5}">root</text>` +
        `</g>`
      );
    }

    // Dependency arcs
    arcs.forEach(arc => {
      const dir = arc.depIdx > arc.headIdx ? 1 : -1;
      const x1 = centers[arc.headIdx] + dir * 6;
      const x2 = centers[arc.depIdx] - dir * 4;
      const h = 18 + arc.level * 25;
      const yCtrl = yBase - h;
      const yApex = yBase - 0.75 * h;
      const xMid = (x1 + x2) / 2;
      const isSpoken = arc.deprel.includes(':') && /reform|filler|tag|insert|parenth|restart/.test(arc.deprel);
      const cls = isSpoken ? ' arc-spoken' : '';
      const lblW = Math.max(24, arc.deprel.length * 6.4 + 8);
      svgParts.push(
        `<g class="ud-edge" data-head="${arc.head}" data-dep="${arc.id}">` +
          `<path class="ud-arc${cls}" d="M ${x1} ${yBase} C ${x1} ${yCtrl}, ${x2} ${yCtrl}, ${x2} ${yBase - 2}" />` +
          `<polygon class="ud-arrow${cls}" points="${x2 - 3.8},${yBase - 8} ${x2},${yBase} ${x2 + 3.8},${yBase - 8}" />` +
          `<rect class="ud-deprel-bg" x="${xMid - lblW / 2}" y="${yApex - 8}" width="${lblW}" height="14" rx="3" />` +
          `<text class="ud-deprel${cls}" x="${xMid}" y="${yApex + 2.5}">${esc(arc.deprel)}</text>` +
        `</g>`
      );
    });

    // Cross-turn outgoing Coconstruct / Backchannel badges above tokens
    if (hasCross) {
      const yCross = isMultiTu ? 22 : 10;
      toks.forEach((t, i) => {
        const cross = t[9];
        if (!cross) return;
        const [ctype, rel, tgt] = cross;
        const shortT = (tgt || '').replace(CONV.code + '_', 'F ');
        const txt = `↗ ${rel} → ${shortT}`;
        const bw = Math.max(66, txt.length * 6.1 + 14);
        const xc = clamp(centers[i], bw / 2 + 4, totalW - bw / 2 - 4);
        svgParts.push(
          `<g class="ud-cross-group ud-cross-${ctype}" data-open-tree="${esc(tgt)}" title="Apri albero di ${esc(tgt)}">` +
            `<rect class="ud-cross-bg" x="${xc - bw / 2}" y="${yCross}" width="${bw}" height="17" />` +
            `<text class="ud-cross-txt" x="${xc}" y="${yCross + 11.5}">${esc(txt)}</text>` +
          `</g>`
        );
      });
    }

    // Token cards
    const yCard = yBase + 6;
    toks.forEach((t, i) => {
      const [id, form, lemma, upos, head, deprel, feats, tuId, extNote] = t;
      const x = lefts[i], w = widths[i], xc = centers[i];
      const [uBg, uFg] = UPOS_STYLE[upos] || ['#f2f0ec', '#555'];
      const uposW = Math.max(30, upos.length * 6.5 + 10);
      const rootCls = head === 0 ? ' tok-root' : '';
      const lemmaDisplay = extNote ? `${lemma} (${extNote})` : lemma;
      const tip = `${form} · lemma=${lemma} · ${upos}` + (feats ? ` · ${feats}` : '') + (tuId ? ` · TU ${tuId}` : '');

      let featSvg = '';
      if (showFeats && feats) {
        feats.split('|').forEach((f, fi) => {
          featSvg += `<text class="ud-tok-feats" x="${xc}" y="${yCard + 66 + fi * 12}">${esc(f)}</text>`;
        });
      }

      svgParts.push(
        `<g class="ud-tok-group${rootCls}" data-tok-id="${id}" data-head="${head}">` +
          `<title>${esc(tip)}</title>` +
          `<rect class="ud-tok-box" x="${x}" y="${yCard}" width="${w}" height="${cardH}" />` +
          `<text class="ud-tok-id" x="${xc}" y="${yCard + 11}">${id}</text>` +
          `<text class="ud-tok-form" x="${xc}" y="${yCard + 26}">${esc(form)}</text>` +
          `<rect class="ud-upos-pill" x="${xc - uposW / 2}" y="${yCard + 32}" width="${uposW}" height="14" fill="${uBg}" />` +
          `<text class="ud-upos-txt" x="${xc}" y="${yCard + 42.5}" fill="${uFg}">${esc(upos)}</text>` +
          `<text class="ud-tok-lemma" x="${xc}" y="${yCard + 56}">${esc(lemmaDisplay)}</text>` +
          featSvg +
        `</g>`
      );
    });

    // Multiword token (MWT) brackets underneath
    if (hasMwt) {
      const yMwt = yCard + cardH + 5;
      tree.mwts.forEach(([a, b, surface]) => {
        const ia = idxById[a], ib = idxById[b];
        if (ia == null || ib == null) return;
        const xL = lefts[ia] + 6;
        const xR = lefts[ib] + widths[ib] - 6;
        const xm = (xL + xR) / 2;
        svgParts.push(
          `<path class="ud-mwt-line" d="M ${xL} ${yMwt} L ${xL} ${yMwt + 5} L ${xR} ${yMwt + 5} L ${xR} ${yMwt}" />` +
          `<text class="ud-mwt-txt" x="${xm}" y="${yMwt + 17}">${esc(surface)}</text>`
        );
      });
    }

    svgParts.push(`</svg>`);
    return svgParts.join('');
  }

  function renderTreeDrawer(sid) {
    const tree = CONV.ud_trees && CONV.ud_trees[sid];
    if (!tree) return '';
    return (
      `<div class="ud-drawer" data-drawer-sent="${esc(sid)}">` +
        `<div class="ud-drawer-head">` +
          `<span class="ud-drawer-id">${esc(sid)}</span>` +
          `<span class="turn-speaker ${spkClass(tree.speaker)}">${esc(tree.speaker)}</span>` +
          `<span class="ud-drawer-text">${esc(tree.text)}</span>` +
          `<span class="ud-drawer-actions">` +
            `<button type="button" class="ud-feats-btn${state.showFeats ? ' active' : ''}" data-action="toggle-feats">morfologia</button>` +
            `<button type="button" class="ud-close-btn" data-close-tree="${esc(sid)}" title="Chiudi albero">×</button>` +
          `</span>` +
        `</div>` +
        `<div class="ud-svg-wrap">${renderUdTreeSvg(tree, state.showFeats)}</div>` +
      `</div>`
    );
  }

  // ── Layer toggles ──
  function renderLayerControls() {
    const wrap = document.getElementById('layer-list');
    wrap.innerHTML = CONV.layers.map(lk => {
      const active = state.activeLayers.includes(lk);
      const lbl = (CONV.layer_labels && CONV.layer_labels[lk]) || LAYER_DEFS[lk].label;
      return (
        `<button type="button" class="layer-btn layer-${lk}${active ? ' active' : ''}" data-toggle-layer="${lk}">` +
          `<span class="sw"></span><span>${esc(lbl)}</span>` +
        `</button>`
      );
    }).join('');
  }

  function renderRails(row, spk, includeBridges) {
    const rMap = (row.rails && row.rails[spk]) || {};
    const slots = state.activeLayers.map(lk => {
      const rawBars = rMap[lk] || [];
      const bars = includeBridges ? rawBars : rawBars.filter(b => b.pos !== 'bridge');
      if (!bars.length) return `<div class="rail-slot empty" data-layer="${lk}"></div>`;
      const stackCls = bars.length > 1 ? ' is-stack' : '';
      const segs = bars.map(b => {
        const hasTree = lk === 'sent' && HAS_TREES && CONV.ud_trees[b.uid];
        const treeAttr = hasTree ? ` data-toggle-tree="${esc(b.uid)}"` : '';
        return (
          `<div class="rail-seg${hasTree ? ' has-tree' : ''}" style="flex-grow:${b.w}" ` +
          `data-layer="${lk}" data-unit="${esc(lk + '::' + b.uid)}"${treeAttr} title="${esc(unitTitle(lk, b.uid))}">` +
            `<span class="rail-bar layer-${lk} pos-${b.pos}"></span>` +
          `</div>`
        );
      }).join('');
      return `<div class="rail-slot${stackCls}" data-layer="${lk}">${segs}</div>`;
    }).join('');
    return `<div class="rail-group">${slots}</div>`;
  }

  function renderTuContent(tu) {
    const spans = tu.spans;
    const parts = [];
    const showSent = state.activeLayers.includes('sent');
    const showIu = state.activeLayers.includes('iu');

    for (let i = 0; i < spans.length; i++) {
      const sp = spans[i];
      if (i > 0) {
        const prev = spans[i - 1];
        const sentChanged = showSent && sp.layers.sent && prev.layers.sent && sp.layers.sent !== prev.layers.sent;
        const iuChanged = showIu && sp.layers.iu && prev.layers.iu && sp.layers.iu !== prev.layers.iu;
        if (sentChanged) parts.push(`<span class="sub-cut cut-sent" title="Confine frase">‖</span>`);
        else if (iuChanged) parts.push(`<span class="sub-cut cut-iu" title="Confine IU">/</span>`);
        else parts.push(' ');
      }

      const unitAttrs = state.activeLayers
        .filter(lk => sp.layers[lk])
        .map(lk => `data-u-${lk}="${esc(sp.layers[lk])}"`)
        .join(' ');
      const unitPairs = state.activeLayers
        .filter(lk => sp.layers[lk])
        .map(lk => `${lk}::${sp.layers[lk]}`)
        .join('|');

      let extraHtml = '';
      if (showSent) {
        if (sp.cocon && sp.cocon.length) {
          sp.cocon.forEach(c => {
            const lbl = c.deprel ? `cocon:${c.deprel}` : 'cocon';
            const tgt = (c.target_sent || '').replace(CONV.code + '_', 'F ');
            extraHtml += `<span class="syn-pill syn-cocon" data-open-tree="${esc(c.target_sent)}" title="Vai a ${esc(c.target_sent)} e apri albero">${esc(lbl)} → ${esc(tgt)}</span>`;
          });
        }
        if (sp.backch && sp.backch.length) {
          sp.backch.forEach(b => {
            const tgt = (b.target_sent || '').replace(CONV.code + '_', 'F ');
            extraHtml += `<span class="syn-pill syn-bc" data-open-tree="${esc(b.target_sent)}" title="Vai a ${esc(b.target_sent)} e apri albero">bc → ${esc(tgt)}</span>`;
          });
        }
        if (HAS_TREES && sp.sent_end && CONV.ud_trees[sp.sent_end]) {
          const isOpen = state.openTrees.has(sp.sent_end);
          extraHtml += `<button type="button" class="tree-trigger${isOpen ? ' open' : ''}" data-toggle-tree="${esc(sp.sent_end)}" title="Mostra/nascondi albero sintattico UD (${esc(sp.sent_end)})">UD</button>`;
        }
      }

      parts.push(`<span class="sub-span" ${unitAttrs} data-units="${esc(unitPairs)}">${spanHtml(sp)}${extraHtml}</span>`);
    }
    return parts.join('');
  }

  // Collect open drawers anchored to the final TU row of each open sentence
  function getDrawersForRow(row) {
    if (!state.openTrees.size || !state.activeLayers.includes('sent')) return '';
    const drawers = [];
    Object.values(row.cells).forEach(tuIdx => {
      const tu = CONV.tus[tuIdx];
      tu.spans.forEach(sp => {
        if (sp.sent_end && state.openTrees.has(sp.sent_end)) {
          drawers.push(renderTreeDrawer(sp.sent_end));
        }
      });
    });
    return drawers.join('');
  }

  // ── Render Transcript (TU-based, Columns OR Linear) ──
  function renderTranscript() {
    const isCols = state.layout === 'columns';
    document.body.classList.toggle('layout-columns', isCols);
    const el = document.getElementById('transcript');

    const railHeaders = state.activeLayers
      .map(lk => `<span class="sh-rail-lbl layer-${lk}" title="${esc((CONV.layer_labels && CONV.layer_labels[lk]) || LAYER_DEFS[lk].label)}">${esc(LAYER_DEFS[lk].short)}</span>`)
      .join('');

    const parts = [];

    if (isCols) {
      const timeCol = state.showTimes ? '3.4rem ' : '';
      el.style.setProperty('--score-cols', `${timeCol}repeat(${CONV.speakers.length}, minmax(0, 1fr))`);

      const spkHeads = CONV.speakers.map(spk =>
        `<div class="sh-spk">` +
          `<div class="sh-rails">${railHeaders}</div>` +
          `<span class="sh-spk-name ${spkClass(spk)}"><span class="dot ${spkClass(spk)}"></span>${esc(spk)}</span>` +
        `</div>`
      ).join('');
      parts.push(`<div class="score-head">${state.showTimes ? '<div class="sh-time"></div>' : ''}${spkHeads}</div>`);

      CONV.rows.forEach(r => {
        const timeCell = state.showTimes ? `<div class="sc-time">${esc(fmtMs(r.begin))}</div>` : '';
        const cells = CONV.speakers.map(spk => {
          const railsHtml = renderRails(r, spk, true);
          const tuIdx = r.cells[spk];
          if (tuIdx == null) {
            return `<div class="sc-spk-cell">${railsHtml}<div class="tu-body empty"></div></div>`;
          }
          const tu = CONV.tus[tuIdx];
          return (
            `<div class="sc-spk-cell">` +
              railsHtml +
              `<div class="tu-body" data-tu-idx="${tuIdx}" data-begin-ms="${tu.begin ?? ''}" data-end-ms="${tu.end ?? ''}">` +
                renderTuContent(tu) +
              `</div>` +
            `</div>`
          );
        }).join('');
        parts.push(`<div class="tu-row" data-begin-ms="${r.begin ?? ''}" data-end-ms="${r.end ?? ''}">${timeCell}${cells}${getDrawersForRow(r)}</div>`);
      });
    } else {
      el.style.setProperty('--score-cols', '1fr');
      if (state.activeLayers.length) {
        parts.push(`<div class="score-head"><div class="sh-spk"><div class="sh-rails">${railHeaders}</div></div></div>`);
      }
      let prevSpk = null;
      CONV.rows.forEach(r => {
        Object.keys(r.cells).forEach(spk => {
          const tuIdx = r.cells[spk];
          const tu = CONV.tus[tuIdx];
          const showSpk = spk !== prevSpk;
          prevSpk = spk;
          const timeHtml = state.showTimes ? `<span class="turn-time-sub">${esc(fmtRange(tu.begin, tu.end))}</span>` : '';

          const tuDrawers = [];
          if (state.openTrees.size && state.activeLayers.includes('sent')) {
            tu.spans.forEach(sp => {
              if (sp.sent_end && state.openTrees.has(sp.sent_end)) tuDrawers.push(renderTreeDrawer(sp.sent_end));
            });
          }

          parts.push(
            `<div class="tu-row" data-begin-ms="${tu.begin ?? ''}" data-end-ms="${tu.end ?? ''}">` +
              `<div class="sc-spk-cell">` +
                renderRails(r, spk, false) +
                `<div class="tu-body" data-tu-idx="${tuIdx}" data-begin-ms="${tu.begin ?? ''}" data-end-ms="${tu.end ?? ''}">` +
                  `<div class="lin-turn">` +
                    `<div><span class="turn-speaker ${spkClass(spk)}">${showSpk ? esc(spk) : ''}</span>${timeHtml}</div>` +
                    `<div>${renderTuContent(tu)}</div>` +
                  `</div>` +
                `</div>` +
              `</div>` +
              tuDrawers.join('') +
            `</div>`
          );
        });
      });
    }

    el.innerHTML = parts.join('\n');
    updateTimeline();
  }

  // ── Pure Hover Highlighting (rails, text, timeline, and SVG UD tree tokens!) ──
  function clearHover() {
    document.querySelectorAll('.hl-primary, .hl-secondary, .hl-tu, .hl-iu, .hl-sent, .hl-mix, .hover-linked')
      .forEach(n => n.classList.remove('hl-primary', 'hl-secondary', 'hl-tu', 'hl-iu', 'hl-sent', 'hl-mix', 'hover-linked'));
  }

  function clearTreeHover(svg) {
    if (!svg) return;
    svg.querySelectorAll('.arc-dim, .arc-hl, .tok-hl, .tok-rel')
      .forEach(n => n.classList.remove('arc-dim', 'arc-hl', 'tok-hl', 'tok-rel'));
  }

  document.addEventListener('mouseover', function(ev) {
    // 0. Hovering a token inside an open SVG UD tree -> highlight its head & dependent arcs
    const tokG = ev.target.closest('.ud-tok-group');
    if (tokG) {
      const svg = tokG.closest('.ud-svg');
      clearTreeHover(svg);
      const tid = tokG.dataset.tokId;
      const head = tokG.dataset.head;
      tokG.classList.add('tok-hl');
      const relatedToks = new Set([tid]);
      if (head && head !== '0') relatedToks.add(head);
      svg.querySelectorAll('.ud-edge').forEach(edge => {
        const eh = edge.dataset.head, ed = edge.dataset.dep;
        const match = (ed === tid) || (eh === tid);
        edge.querySelectorAll('.ud-arc, .ud-arrow, .ud-deprel').forEach(n => {
          n.classList.add(match ? 'arc-hl' : 'arc-dim');
        });
        if (match) { relatedToks.add(eh); relatedToks.add(ed); }
      });
      svg.querySelectorAll('.ud-tok-group').forEach(other => {
        if (other !== tokG && relatedToks.has(other.dataset.tokId)) other.classList.add('tok-rel');
      });
      return;
    }

    // 1. Hovering a rail segment
    const railSeg = ev.target.closest('.rail-seg[data-unit]');
    if (railSeg) {
      clearHover();
      const key = railSeg.dataset.unit;
      const [lk, uid] = key.split('::');
      document.querySelectorAll(`.rail-seg[data-unit="${CSS.escape(key)}"]`)
        .forEach(n => n.classList.add('hl-primary'));
      document.querySelectorAll(`.sub-span[data-u-${lk}="${CSS.escape(uid)}"]`)
        .forEach(n => n.classList.add('hl-' + lk));
      return;
    }

    // 2. Hovering a text sub-span
    const sub = ev.target.closest('.sub-span[data-units]');
    if (sub) {
      clearHover();
      sub.classList.add('hl-mix');
      (sub.dataset.units || '').split('|').filter(Boolean).forEach(pair => {
        document.querySelectorAll(`.rail-seg[data-unit="${CSS.escape(pair)}"]`)
          .forEach(n => n.classList.add('hl-secondary'));
      });
      const tuBody = sub.closest('[data-tu-idx]');
      if (tuBody) {
        document.querySelectorAll(`.timeline [data-tu-idx="${tuBody.dataset.tuIdx}"]`)
          .forEach(n => n.classList.add('hover-linked'));
      }
      return;
    }

    // 3. Hovering a timeline TU marker/segment
    const tlItem = ev.target.closest('.timeline [data-tu-idx]');
    if (tlItem) {
      clearHover();
      document.querySelectorAll(`[data-tu-idx="${tlItem.dataset.tuIdx}"]`)
        .forEach(n => n.classList.add('hover-linked'));
    }
  });

  document.addEventListener('mouseout', function(ev) {
    const tokG = ev.target.closest('.ud-tok-group');
    if (tokG) {
      const relTok = ev.relatedTarget && ev.relatedTarget.closest ? ev.relatedTarget.closest('.ud-tok-group') : null;
      if (relTok !== tokG) clearTreeHover(tokG.closest('.ud-svg'));
      return;
    }
    const target = ev.target.closest('.rail-seg[data-unit], .sub-span[data-units], .timeline [data-tu-idx]');
    if (!target) return;
    const rel = ev.relatedTarget && ev.relatedTarget.closest
      ? ev.relatedTarget.closest('.rail-seg[data-unit], .sub-span[data-units], .timeline [data-tu-idx]')
      : null;
    if (rel === target) return;
    if (!rel) clearHover();
  });

  // ── Standard KIParla TU-based Bottom Timeline ──
  function clamp(v, lo, hi) { return Math.min(Math.max(v, lo), hi); }
  function getWindow() {
    const span = 1 / state.timelineZoom;
    const start = clamp(state.timelineCenter - span / 2, 0, 1 - span);
    return { start, end: start + span, span };
  }
  function ratioToPct(r) {
    const w = getWindow();
    return ((r - w.start) / w.span) * 100;
  }
  function updateTimelineGeometry(focusRatio) {
    const tl = document.getElementById('timeline');
    if (!tl) return;
    if (typeof focusRatio === 'number' && Number.isFinite(focusRatio)) state.timelineCenter = focusRatio;
    const w = getWindow();
    tl.querySelectorAll('.timeline-marker').forEach(m => {
      const r = parseFloat(m.dataset.ratio || '0');
      const vis = r >= w.start && r <= w.end;
      m.style.display = vis ? 'block' : 'none';
      if (vis) m.style.left = ratioToPct(r) + '%';
    });
    tl.querySelectorAll('.speaker-segment').forEach(s => {
      const sr = parseFloat(s.dataset.startRatio || '0');
      const er = parseFloat(s.dataset.endRatio || sr);
      const cs = Math.max(sr, w.start);
      const ce = Math.min(er, w.end);
      const vis = ce > cs;
      s.style.display = vis ? 'block' : 'none';
      if (vis) {
        s.style.left = ratioToPct(cs) + '%';
        s.style.width = Math.max(((ce - cs) / w.span) * 100, 0.35) + '%';
      }
    });
    const zl = tl.querySelector('.timeline-zoom-label');
    if (zl) zl.textContent = state.timelineZoom.toFixed(1) + 'x';
  }
  function getTimedBodies() {
    return Array.from(document.querySelectorAll('#transcript .tu-body[data-tu-idx][data-begin-ms]'))
      .filter(el => el.dataset.beginMs !== '');
  }
  function setTimelineState(turn) {
    const tl = document.getElementById('timeline');
    if (!tl || !turn || !CONV.max_end) return;
    const b = parseInt(turn.dataset.beginMs || '0', 10);
    const e = parseInt(turn.dataset.endMs || turn.dataset.beginMs || '0', 10);
    const ratio = clamp(b / CONV.max_end, 0, 1);
    updateTimelineGeometry(ratio);
    const ph = tl.querySelector('.timeline-playhead');
    if (ph) { ph.dataset.ratio = ratio; ph.style.left = ratioToPct(ratio) + '%'; }
    const cur = tl.querySelector('.timeline-current');
    if (cur) cur.textContent = fmtRange(b, e) || '0:00';
    tl.querySelectorAll('.timeline-marker, .speaker-segment').forEach(n => {
      n.classList.toggle('active', n.dataset.tuIdx === turn.dataset.tuIdx);
    });
  }
  function updateTimeline() {
    const tl = document.getElementById('timeline');
    if (!tl) return;
    if (!state.showTimeline || !CONV.max_end) {
      tl.classList.add('hidden');
      document.body.classList.add('timeline-collapsed');
      return;
    }
    tl.classList.remove('hidden');
    document.body.classList.remove('timeline-collapsed');
    if (state.isDragging) return;
    const turns = getTimedBodies();
    if (!turns.length) return;
    const targetY = window.innerHeight * 0.42;
    let best = turns[0], bestD = Infinity;
    for (const t of turns) {
      const r = t.getBoundingClientRect();
      const d = Math.abs((r.top + r.height / 2) - targetY);
      if (d < bestD) { bestD = d; best = t; }
    }
    setTimelineState(best);
  }
  function scrollToNode(node) {
    if (!node) return;
    const r = node.getBoundingClientRect();
    window.scrollTo({ top: Math.max(window.scrollY + r.top - window.innerHeight * 0.25, 0), behavior: 'smooth' });
  }
  function scrollToTu(tuIdx) {
    scrollToNode(document.querySelector(`#transcript .tu-body[data-tu-idx="${tuIdx}"]`));
  }
  function ratioFromPointer(ev) {
    const track = document.querySelector('.timeline-track');
    const r = track.getBoundingClientRect();
    const x = ev.clientX != null ? ev.clientX : (ev.touches && ev.touches[0] ? ev.touches[0].clientX : 0);
    const inset = 7;
    const local = clamp((x - r.left - inset) / Math.max(r.width - inset * 2, 1), 0, 1);
    const w = getWindow();
    return w.start + local * w.span;
  }
  function syncToRatio(ratio) {
    const turns = getTimedBodies();
    if (!turns.length || !CONV.max_end) return;
    const targetMs = ratio * CONV.max_end;
    let best = turns[0], bestD = Infinity;
    for (const t of turns) {
      const b = parseInt(t.dataset.beginMs || '0', 10);
      const e = parseInt(t.dataset.endMs || t.dataset.beginMs || '0', 10);
      const d = Math.abs((b + (e - b) / 2) - targetMs);
      if (d < bestD) { bestD = d; best = t; }
    }
    setTimelineState(best);
    scrollToTu(best.dataset.tuIdx);
  }

  // ── Controls wiring ──
  function syncButtons() {
    document.querySelectorAll('[data-layout]').forEach(b => b.classList.toggle('active', b.dataset.layout === state.layout));
    document.querySelectorAll('[data-style]').forEach(b => b.classList.toggle('active', b.dataset.style === state.style));
    document.getElementById('btn-times').classList.toggle('active', state.showTimes);
    document.getElementById('btn-timeline').classList.toggle('active', state.showTimeline);
  }

  document.addEventListener('click', function(ev) {
    const toggleTree = ev.target.closest('[data-toggle-tree]');
    if (toggleTree) {
      const sid = toggleTree.dataset.toggleTree;
      if (state.openTrees.has(sid)) state.openTrees.delete(sid);
      else state.openTrees.add(sid);
      renderTranscript();
      return;
    }

    const closeTree = ev.target.closest('[data-close-tree]');
    if (closeTree) {
      state.openTrees.delete(closeTree.dataset.closeTree);
      renderTranscript();
      return;
    }

    const openTree = ev.target.closest('[data-open-tree]');
    if (openTree) {
      const sid = openTree.dataset.openTree;
      if (CONV.ud_trees && CONV.ud_trees[sid]) {
        state.openTrees.add(sid);
        renderTranscript();
        const drawer = document.querySelector(`.ud-drawer[data-drawer-sent="${CSS.escape(sid)}"]`);
        if (drawer) scrollToNode(drawer);
      }
      return;
    }

    const toggleLayer = ev.target.closest('[data-toggle-layer]');
    if (toggleLayer) {
      const lk = toggleLayer.dataset.toggleLayer;
      if (state.activeLayers.includes(lk)) {
        state.activeLayers = state.activeLayers.filter(x => x !== lk);
      } else {
        state.activeLayers = CONV.layers.filter(x => x === lk || state.activeLayers.includes(x));
      }
      renderLayerControls();
      renderTranscript();
      return;
    }

    const layoutBtn = ev.target.closest('[data-layout]');
    if (layoutBtn) { state.layout = layoutBtn.dataset.layout; syncButtons(); renderTranscript(); return; }

    const styleBtn = ev.target.closest('[data-style]');
    if (styleBtn) { state.style = styleBtn.dataset.style; syncButtons(); renderTranscript(); return; }

    const jumpEl = ev.target.closest('.timeline-marker, .speaker-segment');
    if (jumpEl) { ev.stopPropagation(); scrollToTu(jumpEl.dataset.tuIdx); return; }

    const act = ev.target.closest('[data-action]');
    if (!act) return;
    const a = act.dataset.action;
    if (a === 'toggle-times') { state.showTimes = !state.showTimes; syncButtons(); renderTranscript(); }
    else if (a === 'toggle-timeline') { state.showTimeline = !state.showTimeline; syncButtons(); updateTimeline(); }
    else if (a === 'toggle-feats') { state.showFeats = !state.showFeats; renderTranscript(); }
    else if (a === 'toggle-sidebar') {
      const sb = document.getElementById('sidebar');
      const open = sb.classList.toggle('open');
      document.querySelector('.sidebar-toggle').classList.toggle('active', open);
    }
    else if (a === 'font-inc') { state.fontSize = Math.min(state.fontSize + 1, 24); document.documentElement.style.setProperty('--transcript-font-size', state.fontSize + 'px'); }
    else if (a === 'font-dec') { state.fontSize = Math.max(state.fontSize - 1, 11); document.documentElement.style.setProperty('--transcript-font-size', state.fontSize + 'px'); }
    else if (a === 'zoom-in') {
      state.timelineZoom = clamp(Math.round(state.timelineZoom * 1.25 * 10) / 10, 1, 12);
      const ph = document.querySelector('.timeline-playhead');
      updateTimelineGeometry(parseFloat((ph && ph.dataset.ratio) || String(state.timelineCenter)));
      updateTimeline();
    }
    else if (a === 'zoom-out') {
      state.timelineZoom = clamp(Math.round(state.timelineZoom * 0.8 * 10) / 10, 1, 12);
      const ph = document.querySelector('.timeline-playhead');
      updateTimelineGeometry(parseFloat((ph && ph.dataset.ratio) || String(state.timelineCenter)));
      updateTimeline();
    }
  });

  document.addEventListener('pointerdown', function(ev) {
    if (ev.target.closest('.timeline-marker, .speaker-segment')) return;
    if (ev.target.closest('.timeline-track')) {
      state.isDragging = true;
      document.querySelector('.timeline-playhead').classList.add('dragging');
      syncToRatio(ratioFromPointer(ev));
    }
  });
  window.addEventListener('pointermove', function(ev) {
    if (!state.isDragging) return;
    syncToRatio(ratioFromPointer(ev));
  });
  function stopDrag() {
    if (!state.isDragging) return;
    state.isDragging = false;
    const ph = document.querySelector('.timeline-playhead');
    if (ph) ph.classList.remove('dragging');
  }
  window.addEventListener('pointerup', stopDrag);
  window.addEventListener('pointercancel', stopDrag);
  window.addEventListener('scroll', updateTimeline, { passive: true });
  window.addEventListener('resize', updateTimeline);

  // Release link updater (same as linear2html.js)
  (function() {
    const link = document.getElementById('release-link');
    if (!link || !link.dataset.versionJson || !window.fetch) return;
    fetch(link.dataset.versionJson).then(r => r.ok ? r.json() : null).then(v => {
      if (!v || !v.label) return;
      link.textContent = v.label;
      if (v.url) link.setAttribute('href', v.url);
    }).catch(() => {});
  })();

  syncButtons();
  renderLayerControls();
  renderTranscript();
  updateTimelineGeometry(0);
  updateTimeline();
})();
