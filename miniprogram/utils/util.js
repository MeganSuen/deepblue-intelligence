'use strict';

const config = require('./config');
const api = require('./api');

function metrics() {
  const info = wx.getWindowInfo();
  const statusBarHeight = info.statusBarHeight || 20;
  const capsuleBottom = wx.getMenuButtonBoundingClientRect().bottom || statusBarHeight + 44;
  return { statusBarHeight, capsuleBottom, headerHeight: capsuleBottom + 48, windowHeight: info.windowHeight };
}

function toast(title) {
  wx.showToast({ title, icon: 'none' });
}

function action(work) {
  try {
    return work();
  } catch (error) {
    toast(error.message);
  }
}

function card(item) {
  return { ...item, categoryStyle: config.categoryStyle[item.category], isNational: item.city === '全国', timeText: item.publishDate };
}

function detail(item) {
  return { showDetail: true, detailAnimClass: 'detail-slide-in', detailItem: card(item),
    detailParts: parts(item.detail || item.summary), detailAiParts: parts(item.analysis) };
}

function legacyImage(historical, filename) {
  return historical ? '/images/legacy-local/' + filename : '';
}

function syncDetailFavorite(page) {
  const { detailItem } = page.data;
  if (detailItem) page.setData({ detailItem: { ...detailItem, isFavorited: api.isFavorite(detailItem._id) } });
}

function copyIntel(event) {
  const { id, kind } = event.currentTarget.dataset;
  action(() => {
    const data = api.intelCopy(id, kind);
    wx.setClipboardData({ data, fail: () => toast('复制未完成') });
  });
}

function parts(text) {
  return text ? parseMarkdown(text).map((part, idx) => ({
    ...part, idx,
    ...(part.inlines ? { inlines: part.inlines.map((segment, segIdx) => ({ ...segment, segIdx })) } : {}),
    ...(part.rows ? { rows: part.rows.map((cells, idx) => ({ idx, cells })) } : {})
  })) : [];
}

function briefView(brief, sources = {}, historical = false) {
  const { total, byCategory, hotTracks } = brief.stats;
  const legend = config.categories.map(cat => ({ cat, cls: config.categoryTone[cat], n: byCategory[cat] }));
  const visible = config.categories.filter(cat => brief.synthCards[cat] && brief.featured[cat].length);
  const background = legacyImage(historical, 'bg-' + (Number(brief.date.slice(8, 10)) % 7 + 1) + '.jpg');
  return {
    total, dateLabel: brief.date, legend, background, unavailable: (brief.unavailable || []).join('、'),
    reviewWithheld: (brief.reviewWithheld || []).join('、'),
    segs: legend.map(({ cls, n }) => ({ cls, width: total ? 100 * n / total : 0 })),
    headlines: visible.map(cat => ({ cat, cls: config.categoryTone[cat],
      text: brief.synthCards[cat].title || brief.briefBullets[cat] })).filter(item => item.text),
    bullets: visible.filter(cat => brief.briefBullets[cat])
      .map(cat => ({ cat, cls: config.categoryTone[cat], text: brief.briefBullets[cat] })),
    hot: hotTracks.map(track => track.name + ' ' + track.count).join(' · '),
    cards: visible.map(cat => {
      const names = [...new Set((sources[cat] || []).map(item => item.source))];
      const count = brief.featured[cat].length;
      const { title, summary } = brief.synthCards[cat];
      return { cat, title, summary, count, cls: config.categoryTone[cat], jade: cat === '政策',
        from: names.length ? names.join(' / ') + ' · ' + count + ' 条' : count + ' 条来源' };
    })
  };
}

function parseMarkdown(text) {
  if (!text) return [{ type: 'text', text: '' }];

  var parts = [];
  var lines = text.split('\n');
  var i = 0;
  var paragraphBreak = true;

  while (i < lines.length) {
    var line = lines[i];
    if (/^---+$/.test(line.trim())) {
      parts.push({ type: 'hr', text: '' });
      paragraphBreak = true;
      i++;
      continue;
    }
    var headMatch = line.match(/^(#{2,3})\s+(.+)/);
    if (headMatch) {
      parts.push({ type: 'heading', text: headMatch[2].replace(/\*\*/g, ''), level: headMatch[1].length });
      paragraphBreak = true;
      i++;
      continue;
    }
    if (line.trim().indexOf('|') === 0) {
      var tableLines = [];
      while (i < lines.length && lines[i].trim().indexOf('|') === 0) {
        tableLines.push(lines[i]);
        i++;
      }
      var table = _parseTable(tableLines);
      if (table) {
        parts.push(table);
      }
      paragraphBreak = true;
      continue;
    }
    var ulMatch = line.match(/^[\s]*[-•]\s+(.+)/);
    if (ulMatch) {
      parts.push({ type: 'list-item', prefix: '• ', inlines: _parseInlines(ulMatch[1]) });
      paragraphBreak = true;
      i++;
      continue;
    }
    var olMatch = line.match(/^[\s]*(\d+)[.、]\s*(.+)/);
    if (olMatch) {
      parts.push({ type: 'list-item', prefix: olMatch[1] + '. ', inlines: _parseInlines(olMatch[2]) });
      paragraphBreak = true;
      i++;
      continue;
    }
    if (line.trim() === '') {
      parts.push({ type: 'break', text: '' });
      paragraphBreak = true;
    } else {
      _parseBoldInline(parts, line, 'text', paragraphBreak);
      if (i < lines.length - 1) parts.push({ type: 'break', text: '' });
      paragraphBreak = false;
    }
    i++;
  }

  while (parts.length > 0 && parts[parts.length - 1].type === 'break') parts.pop();
  return parts.length > 0 ? parts : [{ type: 'text', text: text }];
}


function _parseInlines(text) {
  var regex = /\*\*(.+?)\*\*/g;
  var result = [];
  var lastIndex = 0;
  var match;
  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      result.push({ text: text.slice(lastIndex, match.index), bold: false });
    }
    result.push({ text: match[1], bold: true });
    lastIndex = regex.lastIndex;
  }
  if (lastIndex < text.length) {
    result.push({ text: text.slice(lastIndex), bold: false });
  }
  if (result.length === 0) {
    result.push({ text: text, bold: false });
  }
  return result;
}


function _parseBoldInline(parts, text, baseType, isParaStart) {
  const regex = /\*\*(.+?)\*\*/g;
  let lastIndex = 0;
  let match;
  let hasBold = false;
  let firstPush = true;

  function pushPart(part) {
    if (isParaStart && firstPush) part.newParagraph = true;
    parts.push(part);
    firstPush = false;
  }

  while ((match = regex.exec(text)) !== null) {
    hasBold = true;
    if (match.index > lastIndex) {
      pushPart({ type: baseType, text: text.slice(lastIndex, match.index) });
    }
    pushPart({ type: baseType === 'list' && lastIndex === 0 ? 'list-bold' : 'bold', text: match[1] });
    lastIndex = regex.lastIndex;
  }
  if (lastIndex < text.length) {
    pushPart({ type: baseType, text: text.slice(lastIndex) });
  }
  else if (!hasBold && lastIndex === 0) {
    pushPart({ type: baseType, text: text });
  }
}

function _parseTable(tableLines) {
  if (tableLines.length < 2) return null;

  function splitRow(line) {
    var cells = line.split('|');
    if (cells.length > 0 && cells[0].trim() === '') cells.shift();
    if (cells.length > 0 && cells[cells.length - 1].trim() === '') cells.pop();
    var result = [];
    for (var j = 0; j < cells.length; j++) {
      result.push(cells[j].trim());
    }
    return result;
  }

  var headers = splitRow(tableLines[0]);
  if (headers.length === 0) return null;
  var dataStart = 1;
  if (tableLines.length > 1 && /^[\s|:-]+$/.test(tableLines[1].replace(/-/g, ''))) {
    dataStart = 2;
  }

  var rows = [];
  for (var k = dataStart; k < tableLines.length; k++) {
    var row = splitRow(tableLines[k]);
    if (row.length > 0) rows.push(row);
  }

  return { type: 'table', headers: headers, rows: rows };
}

module.exports = { metrics, toast, action, card, detail, parts, briefView, legacyImage, syncDetailFavorite, copyIntel };
