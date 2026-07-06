// ==UserScript==
// @name         Foorweb - Visual Product Dashboard
// @namespace    http://tampermonkey.net/
// @version      3.0
// @description  عرض بيانات منتجات Foorweb في لوحة بصرية بدل Console
// @match        https://*.foorweb.net/*
// @match        https://*.foorweb.store/*
// @match        https://foorweb.net/*
// @match        https://foorweb.store/*
// @match        https://tohila.com/*
// @grant        GM_addStyle
// @run-at       document-end
// ==/UserScript==

(function () {
  'use strict';

  let extractedProducts = [];

  function getProducts() {
    const scriptTag = document.getElementById('__NEXT_DATA__');
    if (!scriptTag) return [];

    const data = JSON.parse(scriptTag.textContent);
    const pageProps = data.props?.pageProps || {};

    if (pageProps.storeData?.allProducts) return pageProps.storeData.allProducts;
    if (pageProps.storeData?.products) return pageProps.storeData.products;
    if (pageProps.product) return [pageProps.product];
    if (pageProps.products) return pageProps.products;
    if (Array.isArray(pageProps.storeData)) return pageProps.storeData;

    return [];
  }

  function cleanProduct(p) {
    return {
      name: p.name || 'بدون اسم',
      id: p.id || '-',
      price: p.price || '-',
      oldPrice: p.oldPrice || '-',
      qty: p.qty ?? '-',
      visits: p.visits ?? 0,
      directViews: p.directViews ?? 0,
      instagramViews: p.instagramViews ?? 0,
      facebookViews: p.facebookViews ?? 0,
      sku: p.sku || '-',
      url: p.url ? '/' + p.url : '-',
      image: p.newImage || p.image || p.gallery?.[0] || p.newGallery?.[0] || '',
      date: p.timeStamp?._seconds
        ? new Date(p.timeStamp._seconds * 1000).toLocaleString('ar-DZ')
        : '-'
    };
  }

  function formatCSV(products) {
    const headers = ['name','id','price','oldPrice','qty','visits','directViews','instagramViews','facebookViews','sku','url','date'];
    const rows = products.map(p =>
      headers.map(h => `"${String(p[h] ?? '').replace(/"/g, '""')}"`).join(',')
    );
    return [headers.join(','), ...rows].join('\n');
  }

  function copyText(text, msg) {
    navigator.clipboard.writeText(text).then(() => toast(msg));
  }

  function toast(msg) {
    const el = document.getElementById('fw-toast');
    el.textContent = msg;
    el.style.display = 'block';
    setTimeout(() => el.style.display = 'none', 2500);
  }

  function renderDashboard(products) {
    extractedProducts = products.map(cleanProduct);

    const totalVisits = extractedProducts.reduce((s, p) => s + Number(p.visits || 0), 0);
    const totalFb = extractedProducts.reduce((s, p) => s + Number(p.facebookViews || 0), 0);
    const totalInsta = extractedProducts.reduce((s, p) => s + Number(p.instagramViews || 0), 0);

    let panel = document.getElementById('fw-dashboard');
    if (panel) panel.remove();

    panel = document.createElement('div');
    panel.id = 'fw-dashboard';

    panel.innerHTML = `
      <div class="fw-header">
        <div>
          <h2>📊 Foorweb Product Dashboard</h2>
          <p>${extractedProducts.length} منتج مستخرج</p>
        </div>
        <button id="fw-close">×</button>
      </div>

      <div class="fw-stats">
        <div><b>${extractedProducts.length}</b><span>المنتجات</span></div>
        <div><b>${totalVisits}</b><span>الزيارات</span></div>
        <div><b>${totalFb}</b><span>Facebook</span></div>
        <div><b>${totalInsta}</b><span>Instagram</span></div>
      </div>

      <div class="fw-actions">
        <input id="fw-search" placeholder="🔍 ابحث باسم المنتج أو SKU..." />
        <button id="fw-copy-json">نسخ JSON</button>
        <button id="fw-copy-csv">نسخ CSV</button>
      </div>

      <div id="fw-toast"></div>

      <div class="fw-table-wrap">
        <table>
          <thead>
            <tr>
              <th>الصورة</th>
              <th>المنتج</th>
              <th>السعر</th>
              <th>الكمية</th>
              <th>زيارات</th>
              <th>Facebook</th>
              <th>Instagram</th>
              <th>SKU</th>
              <th>الرابط</th>
            </tr>
          </thead>
          <tbody id="fw-body"></tbody>
        </table>
      </div>
    `;

    document.body.appendChild(panel);

    document.getElementById('fw-close').onclick = () => panel.remove();
    document.getElementById('fw-copy-json').onclick = () =>
      copyText(JSON.stringify(extractedProducts, null, 2), '✅ تم نسخ JSON');

    document.getElementById('fw-copy-csv').onclick = () =>
      copyText(formatCSV(extractedProducts), '✅ تم نسخ CSV');

    document.getElementById('fw-search').oninput = e => {
      const q = e.target.value.toLowerCase();
      renderRows(extractedProducts.filter(p =>
        p.name.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q)
      ));
    };

    renderRows(extractedProducts);
  }

  function renderRows(products) {
    const body = document.getElementById('fw-body');
    body.innerHTML = products.map(p => `
      <tr>
        <td>${p.image ? `<img src="${p.image}">` : '-'}</td>
        <td class="fw-name">${p.name}<small>${p.id}</small></td>
        <td>${p.price} دج</td>
        <td class="${Number(p.qty) <= 0 ? 'fw-danger' : ''}">${p.qty}</td>
        <td>${p.visits}</td>
        <td>${p.facebookViews}</td>
        <td>${p.instagramViews}</td>
        <td>${p.sku}</td>
        <td>${p.url !== '-' ? `<a href="${p.url}" target="_blank">فتح</a>` : '-'}</td>
      </tr>
    `).join('');
  }

  function createFloatingButton() {
    const btn = document.createElement('button');
    btn.id = 'fw-open-btn';
    btn.textContent = '📊 المنتجات';
    btn.onclick = () => {
      try {
        const products = getProducts();
        if (!products.length) return alert('لم يتم العثور على منتجات');
        renderDashboard(products);
      } catch (e) {
        alert('خطأ: ' + e.message);
      }
    };
    document.body.appendChild(btn);
  }

  GM_addStyle(`
    #fw-open-btn {
      position: fixed;
      bottom: 20px;
      right: 20px;
      z-index: 999999;
      background: linear-gradient(135deg,#4F6B5A,#B89B5E);
      color: white;
      border: none;
      border-radius: 14px;
      padding: 12px 18px;
      font-weight: 800;
      cursor: pointer;
      box-shadow: 0 10px 30px rgba(0,0,0,.25);
    }

    #fw-dashboard {
      position: fixed;
      inset: 30px;
      z-index: 9999999;
      background: #0f1115;
      color: #fff;
      border-radius: 18px;
      box-shadow: 0 20px 80px rgba(0,0,0,.55);
      overflow: hidden;
      direction: rtl;
      font-family: Tahoma, Arial, sans-serif;
    }

    .fw-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 18px 22px;
      background: linear-gradient(135deg,#4F6B5A,#B89B5E);
    }

    .fw-header h2 { margin: 0; font-size: 22px; }
    .fw-header p { margin: 5px 0 0; opacity: .9; }

    #fw-close {
      width: 38px;
      height: 38px;
      border-radius: 50%;
      border: none;
      font-size: 28px;
      cursor: pointer;
      background: rgba(255,255,255,.2);
      color: white;
    }

    .fw-stats {
      display: grid;
      grid-template-columns: repeat(4,1fr);
      gap: 12px;
      padding: 16px;
      background: #151922;
    }

    .fw-stats div {
      background: #202532;
      border: 1px solid #2f3544;
      border-radius: 14px;
      padding: 15px;
      text-align: center;
    }

    .fw-stats b {
      display: block;
      font-size: 24px;
      color: #B89B5E;
    }

    .fw-stats span {
      font-size: 13px;
      color: #c9c9c9;
    }

    .fw-actions {
      display: flex;
      gap: 10px;
      padding: 14px 16px;
      background: #11141b;
    }

    .fw-actions input {
      flex: 1;
      padding: 12px;
      border-radius: 10px;
      border: 1px solid #333;
      background: #1b202b;
      color: white;
      outline: none;
    }

    .fw-actions button {
      padding: 10px 14px;
      border-radius: 10px;
      border: none;
      cursor: pointer;
      background: #B89B5E;
      color: #111;
      font-weight: bold;
    }

    .fw-table-wrap {
      height: calc(100% - 230px);
      overflow: auto;
    }

    #fw-dashboard table {
      width: 100%;
      border-collapse: collapse;
      font-size: 13px;
    }

    #fw-dashboard th {
      position: sticky;
      top: 0;
      background: #1b202b;
      color: #B89B5E;
      padding: 12px;
      text-align: right;
      z-index: 2;
    }

    #fw-dashboard td {
      padding: 10px;
      border-bottom: 1px solid #262b38;
      color: #eee;
      vertical-align: middle;
    }

    #fw-dashboard tr:hover {
      background: #181d27;
    }

    #fw-dashboard img {
      width: 54px;
      height: 54px;
      object-fit: cover;
      border-radius: 10px;
      border: 1px solid #333;
    }

    .fw-name {
      font-weight: bold;
      max-width: 260px;
    }

    .fw-name small {
      display: block;
      color: #888;
      margin-top: 4px;
      direction: ltr;
    }

    .fw-danger {
      color: #ff6b6b !important;
      font-weight: bold;
    }

    #fw-dashboard a {
      color: #B89B5E;
      font-weight: bold;
      text-decoration: none;
    }

    #fw-toast {
      display: none;
      position: absolute;
      top: 100px;
      left: 50%;
      transform: translateX(-50%);
      background: #4F6B5A;
      color: white;
      padding: 10px 18px;
      border-radius: 12px;
      font-weight: bold;
      z-index: 99999999;
    }
  `);

  window.addEventListener('load', () => {
    setTimeout(createFloatingButton, 1000);
  });
})();