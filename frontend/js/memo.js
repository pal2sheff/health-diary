// Памятка для восстановления доступа (PDF): личная ссылка с QR-кодом и 4 одноразовых кода.
// Библиотеки и шрифт загружаются только при нажатии на кнопку.
const loaded = {};
function loadScript(src) {
  if (!loaded[src]) {
    loaded[src] = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error("Не удалось загрузить модуль памятки. Проверьте интернет."));
      document.head.appendChild(s);
    });
  }
  return loaded[src];
}
async function fontBase64(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error("Не удалось загрузить шрифт памятки");
  const bytes = new Uint8Array(await res.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

const fmtDate = (iso) => (iso ? iso.split("-").reverse().join(".") : "");

/**
 * data: { site, link, codes: [4], diaries: [{ title, number, start }], accent: "#rrggbb" }
 */
export async function downloadMemo(data) {
  await Promise.all([loadScript("js/vendor/jspdf.umd.min.js"), loadScript("js/vendor/qrcode.js")]);
  const [reg, bold] = await Promise.all([fontBase64("js/vendor/fonts/DejaVuSans.ttf"), fontBase64("js/vendor/fonts/DejaVuSans-Bold.ttf")]);
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  doc.addFileToVFS("DejaVuSans.ttf", reg);
  doc.addFont("DejaVuSans.ttf", "DejaVu", "normal");
  doc.addFileToVFS("DejaVuSans-Bold.ttf", bold);
  doc.addFont("DejaVuSans-Bold.ttf", "DejaVu", "bold");

  const ink = [28, 34, 48], muted = [102, 112, 133], line = [221, 228, 238];
  const accent = hex(data.accent || "#8d3f52");
  const W = 210, H = 297, M = 14, CX = M + 6, CW = W - 2 * (M + 6);
  const text = (t, x, y, { size = 10, style = "normal", color = ink, maxW, lh = 1.35, align } = {}) => {
    doc.setFont("DejaVu", style);
    doc.setFontSize(size);
    doc.setTextColor(...color);
    const lines = maxW ? doc.splitTextToSize(t, maxW) : [t];
    doc.text(lines, x, y, { lineHeightFactor: lh, align });
    return y + lines.length * size * 0.3528 * lh;
  };

  // фон и шапка
  doc.setFillColor(238, 243, 249);
  doc.rect(0, 0, W, H, "F");
  doc.setFillColor(...accent);
  doc.rect(0, 0, W, 4, "F");
  text("Дневник исследования", M, 16, { size: 13, style: "bold" });
  text("ПАМЯТКА ДЛЯ ВОССТАНОВЛЕНИЯ ДОСТУПА", W - M, 13.5, { size: 7.2, style: "bold", color: muted, align: "right" });
  text(data.site.replace(/^https?:\/\//, "").replace(/\/$/, ""), W - M, 17.5, { size: 7.5, color: muted, align: "right" });

  // карточка
  doc.setFillColor(255, 255, 255);
  doc.roundedRect(M, 24, W - 2 * M, H - 24 - 22, 7, 7, "F");

  // значок и дневник
  let y = 36;
  doc.setFillColor(...tint(accent, 0.88));
  doc.roundedRect(CX, y - 4, 20, 20, 5, 5, "F");
  doc.addImage(await snakePng(accent, tint(accent, 0.88)), "PNG", CX + 1, y - 3, 18, 18);
  text("ВАШ ДНЕВНИК", CX + 26, y + 1, { size: 7.2, style: "bold", color: muted });
  const titles = data.diaries.map((d) => d.title).join(" и ");
  text(titles, CX + 26, y + 9, { size: 16, style: "bold", maxW: CW - 26 });
  y += 26;

  y = text("Сохраните доступ к своей истории", CX, y, { size: 19, style: "bold", maxW: CW, lh: 1.2 }) + 2;
  y = text("Памятка поможет вернуться к истории дневника, если вы очистите данные браузера, смените телефон или откроете дневник в другом браузере.",
    CX, y, { size: 10, color: muted, maxW: CW }) + 2;
  const info = data.diaries.map((d) => `${d.title}: номер участника ${d.number}, начало применения ${fmtDate(d.start)}`).join(". ");
  y = text(`${info}. Памятка создана ${new Date().toLocaleDateString("ru-RU")}.`, CX, y, { size: 8.5, color: muted, maxW: CW }) + 3;

  // ссылка и QR-код
  doc.setDrawColor(...line);
  doc.setLineWidth(0.3);
  doc.line(CX, y, CX + CW, y);
  y += 6;
  const qr = window.qrcode(0, "M");
  qr.addData(data.link);
  qr.make();
  const n = qr.getModuleCount(), qs = 36, cell = qs / n;
  doc.setFillColor(...ink);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) if (qr.isDark(r, c)) doc.rect(CX + c * cell, y + r * cell, cell + 0.02, cell + 0.02, "F");
  }
  let ty = text("Личная ссылка на вашу историю", CX + qs + 8, y + 5, { size: 11.5, style: "bold" }) + 1;
  ty = text(data.link, CX + qs + 8, ty, { size: 8.6, maxW: CW - qs - 8 }) + 1.5;
  text("Откройте ссылку или наведите камеру телефона на QR-код — история откроется сразу. Если ссылка не сработает, используйте один из кодов ниже.",
    CX + qs + 8, ty, { size: 8.5, color: muted, maxW: CW - qs - 8 });
  y += qs + 7;
  doc.line(CX, y, CX + CW, y);
  y += 9;

  // коды
  text("Ваши коды восстановления", CX, y, { size: 12, style: "bold" });
  y += 5;
  const bw = (CW - 6) / 2, bh = 13;
  data.codes.forEach((code, i) => {
    const bx = CX + (i % 2) * (bw + 6), by = y + Math.floor(i / 2) * (bh + 5);
    doc.setFillColor(...tint(accent, 0.93));
    doc.setDrawColor(...tint(accent, 0.75));
    doc.setLineWidth(0.3);
    doc.roundedRect(bx, by, bw, bh, 3, 3, "FD");
    doc.setFont("courier", "normal");
    doc.setFontSize(13);
    doc.setTextColor(...ink);
    doc.text(code, bx + bw / 2, by + bh / 2 + 1.6, { align: "center" });
  });
  y += 2 * bh + 5 + 6;
  text("Каждый код — один вход", CX, y, { size: 8.5, color: muted });
  y += 10;

  // инструкция
  text("Как восстановить доступ", CX, y, { size: 12, style: "bold" });
  y += 7;
  const steps = [
    `Откройте дневник ${data.site.replace(/\/$/, "")} и нажмите «Восстановить» (или отсканируйте QR-код).`,
    "Введите один из кодов восстановления. Каждый код можно использовать только один раз: после входа история перейдёт на это устройство, а на прежнем станет недоступна.",
    "После восстановления скачайте новую памятку в разделе «Моя история» → «Не потеряйте историю».",
  ];
  steps.forEach((s, i) => {
    doc.setFillColor(...tint(accent, 0.88));
    doc.circle(CX + 3, y - 1.2, 3, "F");
    text(String(i + 1), CX + 3, y, { size: 8, style: "bold", color: accent, align: "center" });
    y = text(s, CX + 10, y, { size: 9.5, maxW: CW - 10 }) + 3;
  });

  text("Сохраните PDF в личной папке или распечатайте эту страницу. Не передавайте памятку другим людям.",
    W / 2, H - 12, { size: 8, color: muted, align: "center", maxW: W - 2 * M });
  doc.save("dnevnik-issledovaniya-pamyatka.pdf");
}

// Посох Асклепия (медицинская змейка) — тот же рисунок, что в иконке сайта.
const SNAKE = "M40.5 14.8 C39.08 15.58 34.83 17.72 32 19.5 C29.17 21.28 23.50 23.50 23.5 25.5 C23.50 27.50 29.17 29.50 32 31.5 " +
  "C34.83 33.50 40.50 35.50 40.5 37.5 C40.50 39.50 34.67 41.67 32 43.5 C29.33 45.33 25.17 46.92 24.5 48.5 C23.83 50.08 27.42 52.25 28 53";
function snakePng(fg, bg) {
  const c = (rgb) => `rgb(${rgb.join(",")})`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="256" height="256">
    <g fill="none" stroke-linecap="round" stroke-linejoin="round">
      <path d="M32 8.5v47" stroke="${c(fg)}" stroke-width="5"/>
      <path d="${SNAKE}" stroke="${c(bg)}" stroke-width="7"/>
      <path d="${SNAKE}" stroke="${c(fg)}" stroke-width="3.8"/></g>
    <path d="M38.6 13.1c2.6-1.8 6.6-1.7 7.8.4 1 1.8-.6 3.7-3.5 4-1.7.2-3.3-.2-4.7-.9Z" fill="${c(fg)}" stroke="${c(bg)}" stroke-width="1.2"/>
    <circle cx="43.3" cy="14.6" r=".95" fill="${c(bg)}"/></svg>`;
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const cv = document.createElement("canvas");
      cv.width = cv.height = 256;
      cv.getContext("2d").drawImage(img, 0, 0, 256, 256);
      resolve(cv.toDataURL("image/png"));
    };
    img.onerror = () => reject(new Error("Не удалось подготовить значок памятки"));
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  });
}

function hex(h) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(h).trim());
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [141, 63, 82];
}
function tint(rgb, k) {
  return rgb.map((v) => Math.round(v + (255 - v) * k));
}
