// Shared look of the activity blocks (close to lowlighter/metrics) and stacking them into one SVG.

export const WIDTH = 480;

const STYLE = `<style>
    text { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif, "Apple Color Emoji", "Segoe UI Emoji"; fill: #777; font-size: 14px; }
    .title { fill: #0366d6; font-size: 16px; }
    .small { font-size: 12px; fill: #666; }
    .note { font-size: 11px; fill: #777; fill-opacity: 0.7; }
  </style>`;

export const ICONS = {
  clock: "M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Zm7-3.25v2.992l2.028.812a.75.75 0 0 1-.557 1.392l-2.5-1A.751.751 0 0 1 7 8.25v-3.5a.75.75 0 0 1 1.5 0Z",
  code: "m11.28 3.22 4.25 4.25a.75.75 0 0 1 0 1.06l-4.25 4.25a.749.749 0 0 1-1.275-.326.749.749 0 0 1 .215-.734L13.94 8l-3.72-3.72a.749.749 0 0 1 .326-1.275.749.749 0 0 1 .734.215Zm-6.56 0a.751.751 0 0 1 1.042.018.751.751 0 0 1 .018 1.042L2.06 8l3.72 3.72a.749.749 0 0 1-.326 1.275.749.749 0 0 1-.734-.215L.47 8.53a.75.75 0 0 1 0-1.06Z",
};

export function esc(text) {
  return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// Title line with an octicon, at the given baseline.
export function title(y, icon, text) {
  return `<path transform="translate(5 ${y - 13})" fill="#0366d6" d="${ICONS[icon]}"/>
  <text x="29" y="${y}" class="title">${esc(text)}</text>`;
}

export function block(height, content) {
  return { height, svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}" viewBox="0 0 ${WIDTH} ${height}">
  ${STYLE}
  ${content}
</svg>` };
}

// Blocks one under another; a nested <svg> keeps each block's own coordinates.
export function stack(blocks, gap = 12) {
  let y = 0;
  const parts = blocks.map((b, i) => {
    const part = b.svg.replace("<svg ", `<svg y="${y}" `);
    y += b.height + (i < blocks.length - 1 ? gap : 0);
    return part;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${y}" viewBox="0 0 ${WIDTH} ${y}">
${parts.join("\n")}
</svg>
`;
}
