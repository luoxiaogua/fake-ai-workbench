const HTML_ESCAPES = {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'};
export const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => HTML_ESCAPES[c]);

function localReference(code) {
  const value = String(code ?? '');
  if (/^(?:research|docs|logs)\/[A-Za-z0-9._/-]+\.md$/i.test(value)) {
    return `<a class="wb-inline-ref" href="#" data-open-file="${value}"><code>${value}</code></a>`;
  }
  if (/^asset-[A-Za-z0-9-]+(?:…|\.\.\.)?$/i.test(value)) {
    return `<a class="wb-inline-ref" href="#" data-asset-ref="${value}"><code>${value}</code></a>`;
  }
  if (/^knowledge-[A-Za-z0-9-]+(?:…|\.\.\.)?$/i.test(value)) {
    return `<a class="wb-inline-ref" href="#" data-knowledge-ref="${value}"><code>${value}</code></a>`;
  }
  if (/^[a-f0-9]{6,12}(?:…|\.\.\.)$/i.test(value)) {
    return `<a class="wb-inline-ref" href="#" data-task-ref="${value}"><code>${value}</code></a>`;
  }
  return `<code>${value}</code>`;
}

function inline(raw) {
  let text = escapeHtml(raw);
  const codes = [];
  text = text.replace(/`([^`\n]+)`/g, (_, code) => { codes.push(code); return `\u0000${codes.length - 1}\u0000`; });
  text = text.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  // Protect explicit Markdown links first, then auto-link bare http(s) URLs.
  const links = [];
  text = text.replace(/\[([^\]\n]+)\]\(((?:https?:\/\/|(?:research|docs|logs)\/)[^\s)]+)\)/g, (_, label, target) => {
    const anchor = /^https?:\/\//i.test(target)
      ? `<a href="${target}" target="_blank" rel="noopener noreferrer">${label}</a>`
      : `<a class="wb-inline-ref" href="#" data-open-file="${target}">${label}</a>`;
    links.push(anchor);
    return `\u0001${links.length - 1}\u0001`;
  });
  text = text.replace(/(^|[\s(：:，,；;])(https?:\/\/[^\s<)，。；、）]+)/g, (_, prefix, url) => `${prefix}<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`);
  // Bare local research/doc paths are common in agent output even without backticks.
  text = text.replace(/(^|[\s(：:，,；;])((?:research|docs|logs)\/[A-Za-z0-9._/-]+\.md)/g, (_, prefix, path) => `${prefix}<a class="wb-inline-ref" href="#" data-open-file="${path}"><code>${path}</code></a>`);
  text = text.replace(/\u0001(\d+)\u0001/g, (_, index) => links[Number(index)]);
  text = text.replace(/\u0000(\d+)\u0000/g, (_, index) => localReference(codes[Number(index)]));
  return text;
}

function splitRow(line) {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim());
}

function table(header, rows) {
  const head = `<thead><tr>${header.map(cell => `<th>${inline(cell)}</th>`).join('')}</tr></thead>`;
  const body = rows.map(row => `<tr>${row.map(cell => `<td>${inline(cell)}</td>`).join('')}</tr>`).join('');
  return `<div class="md-table-wrap"><table class="md-table">${head}<tbody>${body}</tbody></table></div>`;
}

/** Small, safe Markdown subset: headings, lists, tables, code fences, bold/italic/code/links. */
export function renderMarkdown(source) {
  const text = String(source ?? '').slice(0, 200000).replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      const buffer = [];
      i += 1;
      while (i < lines.length && !/^\s*```/.test(lines[i])) { buffer.push(lines[i]); i += 1; }
      i += 1;
      out.push(`<pre class="md-code"><code>${escapeHtml(buffer.join('\n'))}</code></pre>`);
      continue;
    }
    if (/^\s*$/.test(line)) { i += 1; continue; }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = Math.min(heading[1].length + 2, 6);
      out.push(`<h${level} class="md-h">${inline(heading[2])}</h${level}>`);
      i += 1;
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const header = splitRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|')) { rows.push(splitRow(lines[i])); i += 1; }
      out.push(table(header, rows));
      continue;
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) { items.push(lines[i].replace(/^\s*[-*+]\s+/, '')); i += 1; }
      out.push(`<ul class="md-list">${items.map(item => `<li>${inline(item)}</li>`).join('')}</ul>`);
      continue;
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) { items.push(lines[i].replace(/^\s*\d+[.)]\s+/, '')); i += 1; }
      out.push(`<ol class="md-list">${items.map(item => `<li>${inline(item)}</li>`).join('')}</ol>`);
      continue;
    }
    const buffer = [];
    while (i < lines.length) {
      const current = lines[i];
      if (/^\s*$/.test(current) || /^\s*```/.test(current) || /^#{1,6}\s+/.test(current) || /^\s*[-*+]\s+/.test(current) || /^\s*\d+[.)]\s+/.test(current)) break;
      if (current.includes('|') && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) break;
      buffer.push(current); i += 1;
    }
    if (buffer.length) out.push(`<p class="md-p">${buffer.map(inline).join('<br>')}</p>`);
  }
  return out.join('\n');
}
