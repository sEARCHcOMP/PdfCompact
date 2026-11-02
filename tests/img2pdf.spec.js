// 画像→PDF モードのスモークテスト。v3.7.6 の H3(画像合わせ縦化け)/H4(EXIF無圧縮)の回帰防止。
const { test } = require('@playwright/test');
const { expect, openApp, gotoTab, armCapture, waitCapture, probePdfPixels, dark } = require('./helpers');

/** 生成ボタンの出現を待ってクリック */
async function clickGenerate(page) {
  await page.waitForFunction(() =>
    [...document.querySelectorAll('button')].some(b => /PDF作成/.test(b.textContent) && b.offsetParent), null, { timeout: 20_000 });
  await page.evaluate(() => {
    [...document.querySelectorAll('button')].find(b => /PDF作成/.test(b.textContent) && b.offsetParent).click();
  });
}

test.describe('画像→PDF', () => {

  test('用紙「画像合わせ」: 横長写真が横長ページになり右端まで画像が載る', async ({ page }) => {
    await openApp(page);
    await gotoTab(page, '画像');
    await page.evaluate(async () => {
      const cv = document.createElement('canvas'); cv.width = 800; cv.height = 600;
      cv.getContext('2d').fillStyle = '#999'; cv.getContext('2d').fillRect(0, 0, 800, 600);
      const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.9));
      const inp = document.getElementById('imgFileInput');
      const dt = new DataTransfer();
      dt.items.add(new File([blob], 'landscape.jpg', { type: 'image/jpeg' }));
      inp.files = dt.files;
      inp.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.waitForFunction(() =>
      [...document.querySelectorAll('#modeImgToPdf [data-size]')].some(b => b.dataset.size === 'fit'), null, { timeout: 15_000 });
    await page.evaluate(() => {
      [...document.querySelectorAll('#modeImgToPdf [data-size]')].find(b => b.dataset.size === 'fit').click();
    });
    await armCapture(page);
    await clickGenerate(page);
    const idx = await waitCapture(page, '%PDF');
    const r = await probePdfPixels(page, idx, [['rightEdge', 0.95, 0.5]]);
    expect(r.vpW).toBeGreaterThan(r.vpH);                       // 横長ページ(旧コードは縦に化けた)
    expect(Math.abs(r.vpW / r.vpH - 800 / 600)).toBeLessThan(0.05);  // 縦横比維持
    const p = r.px.rightEdge;
    expect(p.r + p.g + p.b).toBeGreaterThan(300);               // 右端まで画像(灰色)が載る = 右欠けなし
    expect(p.r + p.g + p.b).toBeLessThan(600);
  });

  test('無圧縮 + EXIF回転(Orientation=6)写真が正立して出力される', async ({ page }) => {
    await openApp(page);
    await gotoTab(page, '画像');
    await page.evaluate(async () => {
      // 200x100(左=赤・右=青)のJPEGに Orientation=6 の EXIF APP1 を注入
      // → ブラウザ表示は90度CW回転で 100x200・上=赤・下=青 が正
      const cv = document.createElement('canvas'); cv.width = 200; cv.height = 100;
      const x = cv.getContext('2d');
      x.fillStyle = '#dd0000'; x.fillRect(0, 0, 100, 100);
      x.fillStyle = '#0000dd'; x.fillRect(100, 0, 100, 100);
      const jb = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.95));
      const jbytes = new Uint8Array(await jb.arrayBuffer());
      const exif = new Uint8Array([
        0xFF, 0xE1, 0x00, 0x22,                                  // APP1, len=34
        0x45, 0x78, 0x69, 0x66, 0x00, 0x00,                      // "Exif\0\0"
        0x49, 0x49, 0x2A, 0x00, 0x08, 0x00, 0x00, 0x00,          // TIFF(II), IFD@8
        0x01, 0x00,                                              // entries=1
        0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, 0x06, 0x00, 0x00, 0x00,  // Orientation=6
        0x00, 0x00, 0x00, 0x00,                                  // next IFD
      ]);
      const withExif = new Uint8Array(2 + exif.length + (jbytes.length - 2));
      withExif.set(jbytes.slice(0, 2), 0);
      withExif.set(exif, 2);
      withExif.set(jbytes.slice(2), 2 + exif.length);
      const inp = document.getElementById('imgFileInput');
      const dt = new DataTransfer();
      dt.items.add(new File([new Blob([withExif], { type: 'image/jpeg' })], 'phone.jpg', { type: 'image/jpeg' }));
      inp.files = dt.files;
      inp.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.waitForFunction(() =>
      [...document.querySelectorAll('#modeImgToPdf [data-q]')].some(b => b.dataset.q === 'original'), null, { timeout: 15_000 });
    await page.evaluate(() => {
      [...document.querySelectorAll('#modeImgToPdf [data-q]')].find(b => b.dataset.q === 'original').click();   // 無圧縮
      [...document.querySelectorAll('#modeImgToPdf [data-size]')].find(b => b.dataset.size === 'fit').click();  // 画像合わせ
    });
    await armCapture(page);
    await clickGenerate(page);
    const idx = await waitCapture(page, '%PDF');
    const r = await probePdfPixels(page, idx, [['top', 0.5, 0.25], ['bottom', 0.5, 0.75]]);
    expect(r.vpH).toBeGreaterThan(r.vpW);          // 縦長(正立)。旧コードは横倒しだった
    expect(r.px.top.r).toBeGreaterThan(150);       // 上=赤
    expect(r.px.top.b).toBeLessThan(100);
    expect(r.px.bottom.b).toBeGreaterThan(150);    // 下=青
    expect(r.px.bottom.r).toBeLessThan(100);
  });

  // heic2any が弾く HDR/マルチイメージ HEIC は 新 libheif フォールバックへ回す(v4.2.0)。
  // 実 2MB wasm の取得はテストで避け、libheif スクリプト注入が試みられることで配線を固定する。
  test('HEIC: heic2any が非対応形式で失敗したら libheif フォールバックを試みる', async ({ page }) => {
    await openApp(page);
    await gotoTab(page, '画像');
    const r = await page.evaluate(async () => {
      // heic2any を必ず「非対応形式」で失敗させる(Apple HDR HEIC の実挙動を再現)
      window.heic2any = () => Promise.reject(new Error('ERR_LIBHEIF format not supported'));
      // libheif スクリプト注入を捕捉し、実取得せず即 onerror(2MB回避)。注入されたこと=フォールバック配線の証明
      let libheifRequested = false;
      const origAppend = Node.prototype.appendChild;
      Node.prototype.appendChild = function (node) {
        if (node && node.tagName === 'SCRIPT' && /libheif/.test(node.src || '')) {
          libheifRequested = true;
          setTimeout(() => node.onerror && node.onerror(new Event('error')), 0);
          return node;   // DOM に足さない(実ロードさせない)
        }
        return origAppend.call(this, node);
      };
      // .heic をファイル入力へ(中身はダミー。heic2any は上のスタブで即失敗する)
      const inp = document.getElementById('imgFileInput');
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array([1, 2, 3, 4])], 'hdr.heic', { type: '' }));
      inp.files = dt.files;
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      // 「読み込めません」まで待つ(フォールバックも失敗させたので最終的に失敗表示になる)
      let status = '';
      for (let i = 0; i < 60; i++) {
        await new Promise(res => setTimeout(res, 100));
        status = (document.getElementById('imgStatusMsg') || {}).textContent || '';
        if (libheifRequested && /読み込めません/.test(status)) break;
      }
      Node.prototype.appendChild = origAppend;
      return { libheifRequested, status };
    });
    expect(r.libheifRequested).toBe(true);          // フォールバックが試みられた(=配線が生きている)
    expect(r.status).toMatch(/読み込めません/);      // 最終的な失敗は無言でなく明示される
  });

  test('.HIF(カメラの HEIF)を受け付けて一覧に載る(v4.8.2)', async ({ page }) => {
    await openApp(page);
    await gotoTab(page, '画像');
    const r = await page.evaluate(async () => {
      const cv = document.createElement('canvas'); cv.width = 120; cv.height = 80;
      cv.getContext('2d').fillStyle = '#4a8'; cv.getContext('2d').fillRect(0, 0, 120, 80);
      const jpg = await new Promise(res => cv.toBlob(res, 'image/jpeg', 0.9));
      window.heic2any = () => Promise.resolve(jpg);
      const inp = document.getElementById('imgFileInput');
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array([1, 2, 3, 4])], 'IMG_0007.HIF', { type: '' }));
      inp.files = dt.files;
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      let cards = 0, status = '';
      for (let i = 0; i < 60; i++) {
        await new Promise(res => setTimeout(res, 100));
        cards = document.querySelectorAll('#imgFileGrid .img-file-card').length;
        status = (document.getElementById('imgStatusMsg') || {}).textContent || '';
        if (cards > 0) break;
      }
      return { cards, status, name: document.querySelector('#imgFileGrid .img-file-name')?.textContent };
    });
    expect(r.cards).toBe(1);
    expect(r.status).not.toMatch(/のみ対応/);
    expect(r.name).toBe('IMG_0007.HIF');
  });

});
