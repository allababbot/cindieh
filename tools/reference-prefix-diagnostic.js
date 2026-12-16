/* ============================================================================
 * Cindieh — DIAGNOSTIK JALUR PREFIX REFERENSI, FASE 2  (tempel di DevTools Console)
 * ----------------------------------------------------------------------------
 * YANG SUDAH DIKETAHUI (fase 1, tools/reference-matchmode-diagnostic.js)
 *   Diukur 10 Des 2026 di portal Coretax yang sudah diperbarui:
 *     - "equals" + kode LENGKAP                 -> 1 baris (cepat)
 *     - "startsWith" / "startswith" / "StartsWith"
 *       x 3 bentuk entri (ekstensi, portal, AsString:true) -> 0 BARIS semuanya
 *   Jadi kosakata mode awalan tidak lagi dikenal server. Dan 0 baris itu
 *   penting: kalau server MENGABAIKAN filter yang tidak dikenalnya, hasilnya
 *   akan sama dengan kontrol (1 baris). Nol berarti server MENGEVALUASI nama
 *   mode itu, tidak mengenalnya, lalu gagal-tertutup.
 *
 * PERTANYAAN FASE 2
 *   Masih adakah jalan SATU REQUEST yang mencocokkan AWALAN? Delapan kandidat,
 *   semuanya diukur dengan nilai awalan yang sama:
 *     1. startsWith TANPA bendera : bentuk entri {} - celah yang fase 1 belum tutup
 *     2. startswith TANPA bendera : sama, ejaan kecil
 *     3. wildcard SQL  : Value "B5-0102%"  + MatchMode "equals"
 *     4. wildcard glob : Value "B5-0102*"  + MatchMode "equals"
 *     5. mode "like"   : Value "B5-0102"
 *     6. "contains"    : Value "B5-0102" (dulu bisa 0,2-96,9 detik -> DIBATASI)
 *     7. list + contains : Value ["B5-0102"] - bentuk filter masa di ADR-0043
 *     8. list + startswith : Value ["B5-0102"]
 *   Ditambah satu kontrol hidup: "equals" + kode LENGKAP (harus > 0 baris).
 *   Tanpa kontrol yang hidup, sapuan ini tidak bisa ditafsirkan.
 *
 * KEBENARAN TANAH (bagian yang butuh Anda mengetik)
 *   Skrip lalu meminta Anda mengetik awalan yang SAMA di filter kolom
 *   Referensi MILIK PORTAL (ikon corong di header kolom), lalu merekam body
 *   request yang portal kirim sendiri. Entri itu adalah definisi kosakata yang
 *   dihormati server - kalau portalnya masih bisa mencari awalan, entri itu
 *   jawabannya, dan kalau portalnya TIDAK mengirim request sama sekali
 *   (menyaring di browser), berarti server memang sudah tidak punya jalur
 *   prefix dan perbaikannya harus di sisi klien.
 *   CATATAN: bila portal memang TIDAK punya filter kolom Referensi (itulah
 *   alasan Cindieh menambahkan fitur ini), bagian ini tidak bisa dijalankan.
 *   Lewati dengan  __cindiehRefPrefix.lanjut()  - sapuan otomatis 8 kandidat
 *   tetap berguna dan tidak bergantung pada UI filter portal.
 *
 * CARA PAKAI
 *   1. Buka grid e-Faktur PPN Keluaran (atau PPN Masukan) di portal Coretax dan
 *      pastikan tabelnya sudah pernah tampil.
 *   2. DevTools -> Console -> tempel seluruh isi file ini -> Enter.
 *   3. Skrip menjalankan kontrol + 8 kandidat (~10 detik), lalu BERHENTI dan
 *      meminta Anda mengetik awalan di filter kolom Referensi milik portal.
 *      Lakukan itu; skrip menunggu paling lama CONFIG.tungguPortalMs.
 *      Kalau portal TIDAK punya filter kolom Referensi (itulah alasan fitur
 *      ini ada di Cindieh), langsung lewati:  __cindiehRefPrefix.lanjut()
 *      - sapuan otomatis tetap lengkap dan tidak bergantung pada UI portal.
 *   4. Tunggu blok KESIMPULAN, lalu salin seluruh blok itu.
 *
 * YANG DILAKUKAN SKRIP (dan yang tidak)
 *   - Mengosongkan kolom "Cari Referensi" Cindieh SATU kali lalu menekan Enter,
 *     supaya ada template request grid DAN satu baris nyata sebagai acuan.
 *   - Request uji dikirim dari iframe same-origin yang bersih, jadi TIDAK
 *     melewati patch XHR/fetch Cindieh: yang diukur murni server DJP.
 *   - Selalu berurutan, tidak pernah paralel, jeda CONFIG.jedaMs (bawaan
 *     700 ms, tidak pernah di bawah 500 ms) - pola RATE_LIMITING.md.
 *   - Setiap request uji punya batas waktu sendiri (CONFIG.timeoutMs, 20 detik).
 *     Satu kandidat yang lambat TIDAK boleh menyandera skrip: "contains" pernah
 *     > 96 detik pada data yang sama, jadi ia diukur dengan batas itu dan
 *     dilaporkan sebagai TIMEOUT, bukan ditunggu sampai selesai.
 *   - Hanya membaca data milik sesi login sendiri. Header Authorization/Cookie
 *     dipakai ulang untuk request uji tetapi TIDAK PERNAH dicetak.
 *
 * PERINTAH MANUAL
 *   __cindiehRefPrefix.jalankan()   ulangi seluruh pengukuran
 *   __cindiehRefPrefix.lanjut()     lewati bagian "ketik di filter portal"
 *   __cindiehRefPrefix.hasil        data mentah (JSON)
 *   __cindiehRefPrefix.portal       entri filter yang dikirim portal sendiri
 *   __cindiehRefPrefix.rekomendasi  putusan (atau null)
 *   __cindiehRefPrefix.pulihkan()   lepas semua patch skrip
 * ========================================================================== */

(() => {
  "use strict";

  // ── Konfigurasi (boleh diubah sebelum dijalankan) ────────────────────────
  const CONFIG = {
    /** Kode referensi LENGKAP yang jadi acuan. Kosong = ambil dari grid. */
    referensi: "",
    /** Panjang awalan yang diuji (6 = "B5-0102" untuk "B5-0102/12/26"). */
    panjangPrefix: 6,
    /**
     * Bentuk entri yang dipakai probe. Fase 1 selalu mengirim bendera tambahan
     * (CaseSensitive/AsString); entri milik portal sendiri bisa saja TIDAK
     * membawa keduanya, dan backend yang mem-deserialisasi secara ketat bisa
     * menolak properti yang tidak dikenalnya. Karena itu dua kandidat pertama
     * menguji bentuk TANPA bendera - celah yang fase 1 belum tutup.
     */
    bentuk: { CaseSensitive: false, AsString: false },
    /** Bentuk entri untuk kandidat yang menyebut `bentuk` sendiri. */
    bentukKosong: {},
    /**
     * Kandidat, berurutan. `nilai` menerima awalan dan mengembalikan Value yang
     * dikirim: wildcard adalah string/array biasa, bukan mode khusus.
     */
    kandidat: [
      { label: "tanpa bendera", mode: "startsWith", nilai: (p) => p, bentuk: "bentukKosong" },
      { label: "tanpa bendera (kecil)", mode: "startswith", nilai: (p) => p, bentuk: "bentukKosong" },
      { label: "wildcard %", mode: "equals", nilai: (p) => `${p}%` },
      { label: "wildcard *", mode: "equals", nilai: (p) => `${p}*` },
      { label: "like", mode: "like", nilai: (p) => p },
      { label: "contains", mode: "contains", nilai: (p) => p },
      { label: "list + contains", mode: "contains", nilai: (p) => [p] },
      { label: "list + startswith", mode: "startswith", nilai: (p) => [p] },
    ],
    /** Mode + nilai kontrol: kode lengkap yang menurut laporan masih ketemu. */
    modeKontrol: "equals",
    /** Rows per request uji (10 = default grid portal). */
    rows: 10,
    /** Jeda antar request uji (ms). Tidak pernah dikurangi otomatis. */
    jedaMs: 700,
    /** Batas waktu SATU request uji (ms) - "contains" pernah 96 detik. */
    timeoutMs: 20000,
    /** Berapa lama menunggu Anda mengetik di filter kolom milik portal (ms). */
    tungguPortalMs: 180000,
    /** Kosongkan kolom Cari Referensi sekali di awal untuk mengambil template. */
    muatTemplat: true,
    /** Tiru main.ts, yang mengirim value.toUpperCase() (server case-sensitive). */
    normalisasiHurufBesar: true,
  };

  // ── State ────────────────────────────────────────────────────────────────
  const diag = {
    versi: "1.0.0",
    config: CONFIG,
    hasil: [],
    portal: [],
    rekomendasi: null,
    temuan: [],
    catatan: [],
  };
  window.__cindiehRefPrefix = diag;

  const JEDA_MIN_MS = 500;
  const tidur = (ms) => new Promise((r) => setTimeout(r, ms));
  const jeda = () => tidur(Math.max(JEDA_MIN_MS, Number(CONFIG.jedaMs) || 0));
  const bulat = (n) => (typeof n === "number" && isFinite(n) ? Math.round(n) : null);
  const pathOf = (url) => {
    try {
      return new URL(url, location.href).pathname;
    } catch {
      return String(url || "").slice(0, 80);
    }
  };
  const nilaiTeks = (v) => (Array.isArray(v) ? v : [v]).map((x) => String(x)).join(",");

  // ── Rekaman request & respons ────────────────────────────────────────────
  // Patch skrip ini dipasang PALING LUAR: portal memanggil kita dulu, lalu patch
  // Cindieh. Jadi yang terekam adalah body ORIGINAL milik portal - tanpa filter
  // Reference suntikan ekstensi. Itu yang membuat body ini bisa dipakai sebagai
  // (a) template request uji dan (b) bukti entri filter milik portal sendiri.
  const XHR_PROTO = XMLHttpRequest.prototype;
  const asli = {
    open: XHR_PROTO.open,
    send: XHR_PROTO.send,
    setRequestHeader: XHR_PROTO.setRequestHeader,
    fetch: window.fetch,
  };
  let terpasang = false;
  let iframeRealm = null;
  const templat = { ada: false, url: "", headers: {}, body: "", referensi: null, baris: null };

  /** Heuristik yang sama dengan isPaginatedGridBody() milik ekstensi. */
  function bodyGrid(teks) {
    if (typeof teks !== "string") return false;
    try {
      const p = JSON.parse(teks);
      return !!p && typeof p === "object" && p.First !== undefined && p.Rows !== undefined;
    } catch {
      return false;
    }
  }

  /** Ambil `{ Filters }` dari body, dengan pembaca toleran milik grid-request.ts. */
  function filtersDari(teks) {
    if (typeof teks !== "string" || !teks) return [];
    let p;
    try {
      p = JSON.parse(teks);
    } catch {
      return [];
    }
    const arr = (p && (p.Filters || p.filters)) || [];
    return Array.isArray(arr) ? arr : [];
  }

  /** Entri filter yang menyebut Referensi, apa pun ejaannya. */
  function entriReferensi(filters) {
    return filters.filter((f) => {
      if (!f) return false;
      const nama = String(f.PropertyName || f.propertyName || "");
      const nilai = f.Value !== undefined ? f.Value : f.value;
      return /ref/i.test(nama) && nilai !== undefined && nilai !== null && String(nilaiTeks(nilai)) !== "";
    });
  }

  /** Ambil array baris dari `{ Payload: { Data: [...] } }`. */
  function payloadDari(teks) {
    if (typeof teks !== "string" || !teks) return null;
    if (teks.length > 3000000) return null; // jangan parse body PDF/base64
    let p;
    try {
      p = JSON.parse(teks);
    } catch {
      return null;
    }
    const payload = (p && (p.Payload || p.payload)) || {};
    if (!Array.isArray(payload.Data)) return null;
    return { baris: payload.Data.length, rows: payload.Data };
  }

  function simpanTemplat(url, headers, body) {
    if (!url || !body) return;
    const entri = entriReferensi(filtersDari(body));
    if (entri.length) {
      // Request yang membawa filter Referensi hampir selalu milik portal
      // SENDIRI (filter kolomnya). Entri itu definisi kosakata yang dihormati
      // server, jadi disimpan - tidak ditimpa, cukup dibatasi jumlahnya.
      diag.portal.push({ t: Date.now(), url, entri, body, headers: Object.assign({}, headers) });
      if (diag.portal.length > 20) diag.portal.shift();
      diag.catatan.push(
        `Filter Referensi tertangkap (${pathOf(url)}): ` +
          entri
            .map(
              (e) =>
                `${e.PropertyName || e.propertyName}=${nilaiTeks(e.Value ?? e.value)} / ${e.MatchMode || e.matchMode}`,
            )
            .join(", "),
      );
    }
    // Body ber-filter tetap sah sebagai TEMPLATE: bodyDengan() membuang filter
    // Reference/TaxInvoiceNumber sebelum request uji dikirim, jadi filter portal
    // tidak ikut terbawa. Menolaknya justru membuat skrip gagal total ketika
    // filter kolom portal dibiarkan aktif.
    templat.ada = true;
    templat.url = url;
    templat.headers = Object.assign({}, headers);
    templat.body = body;
  }

  function catatRespons(teks) {
    const info = payloadDari(teks);
    if (!info) return;
    templat.baris = info.baris;
    if (templat.referensi === null) {
      const ketemu = info.rows.find((r) => r && String(r.Reference || "").trim());
      if (ketemu) templat.referensi = String(ketemu.Reference).trim();
    }
    if (!templat.kunciReferensi && info.rows[0]) {
      templat.kunciReferensi = Object.keys(info.rows[0]).filter((k) => /ref/i.test(k));
    }
  }

  function pasangPerekam() {
    if (terpasang) return;
    terpasang = true;

    XHR_PROTO.open = function (method, url) {
      this.__diagUrl = String(url);
      this.__diagHeaders = {};
      return asli.open.apply(this, arguments);
    };

    XHR_PROTO.setRequestHeader = function (nama, nilai) {
      if (this.__diagHeaders) this.__diagHeaders[nama] = nilai;
      return asli.setRequestHeader.apply(this, arguments);
    };

    XHR_PROTO.send = function (body) {
      if (bodyGrid(body)) simpanTemplat(this.__diagUrl, this.__diagHeaders || {}, body);
      if (bodyGrid(body)) {
        this.addEventListener("load", () => {
          try {
            catatRespons(this.responseText);
          } catch {
            /* respons tidak terbaca - abaikan */
          }
        });
      }
      return asli.send.apply(this, arguments);
    };

    // Grid biasanya lewat XHR (itu sebabnya injectFilters() bekerja), tetapi
    // fetch ikut direkam supaya template tetap didapat kalau portal berpindah.
    window.fetch = function (input, init) {
      const url = typeof input === "string" ? input : (input && input.url) || "";
      const body = (init && typeof init.body === "string" && init.body) || "";
      if (bodyGrid(body)) {
        const headers = {};
        const taruh = (h) => {
          if (!h) return;
          if (typeof h.forEach === "function" && typeof h.get === "function") h.forEach((v, k) => (headers[k] = v));
          else if (Array.isArray(h)) for (const [k, v] of h) headers[k] = v;
          else if (typeof h === "object") Object.assign(headers, h);
        };
        taruh(input && input.headers);
        taruh(init && init.headers);
        simpanTemplat(url, headers, body);
        const p = asli.fetch.apply(this, arguments);
        return p.then((res) => {
          try {
            res
              .clone()
              .text()
              .then(catatRespons)
              .catch(() => {});
          } catch {
            /* body sudah terpakai - abaikan */
          }
          return res;
        });
      }
      return asli.fetch.apply(this, arguments);
    };
  }

  function pulihkan() {
    if (!terpasang) return;
    terpasang = false;
    XHR_PROTO.open = asli.open;
    XHR_PROTO.send = asli.send;
    XHR_PROTO.setRequestHeader = asli.setRequestHeader;
    window.fetch = asli.fetch;
    if (iframeRealm && iframeRealm.el && iframeRealm.el.parentNode) {
      iframeRealm.el.parentNode.removeChild(iframeRealm.el);
    }
    iframeRealm = null;
  }
  diag.pulihkan = pulihkan;

  // ── Realm bersih (iframe) untuk request uji ──────────────────────────────
  function realmBersih() {
    if (iframeRealm && iframeRealm.win && !iframeRealm.win.closed) return iframeRealm;
    const f = document.createElement("iframe");
    f.setAttribute("aria-hidden", "true");
    f.style.cssText = "position:fixed;width:0;height:0;border:0;visibility:hidden";
    document.body.appendChild(f);
    iframeRealm = { el: f, win: f.contentWindow };
    diag.catatan.push(
      "Iframe bersih dibuat: request uji tidak melewati patch XHR/fetch Cindieh (murni server DJP).",
    );
    return iframeRealm;
  }

  function requestApi(url, headers, body, timeoutMs) {
    const { win } = realmBersih();
    const XHRc = win.XMLHttpRequest;
    return new Promise((resolve) => {
      const t0 = performance.now();
      const xhr = new XHRc();
      let selesai = false;
      const akhir = (hasil) => {
        if (selesai) return;
        selesai = true;
        resolve(Object.assign({ url, durasiMs: performance.now() - t0 }, hasil));
      };
      try {
        xhr.open("POST", url, true);
        for (const [k, v] of Object.entries(headers || {})) {
          try {
            xhr.setRequestHeader(k, v);
          } catch {
            /* header tidak sah untuk XHR - dilewati */
          }
        }
      } catch (e) {
        akhir({ status: 0, error: String((e && e.message) || e) });
        return;
      }
      xhr.timeout = timeoutMs || CONFIG.timeoutMs;
      xhr.onload = () => {
        const info = payloadDari(xhr.responseText) || {};
        const ok = xhr.status >= 200 && xhr.status < 300;
        akhir({
          status: xhr.status,
          baris: info.baris,
          rows: info.rows,
          error: ok ? null : `HTTP ${xhr.status}`,
        });
      };
      xhr.onerror = () => akhir({ status: 0, error: "network error" });
      xhr.ontimeout = () => akhir({ status: 0, timeout: true, error: `timeout > ${xhr.timeout} ms` });
      try {
        xhr.send(body);
      } catch (e) {
        akhir({ status: 0, error: String((e && e.message) || e) });
      }
    });
  }

  // ── Body request: tiru injectFilters() milik ekstensi ────────────────────
  function bentukDari(nama) {
    if (!nama) return CONFIG.bentuk;
    return CONFIG[nama] || CONFIG.bentuk;
  }

  function entriFilter(nilai, mode, bentuk) {
    return Object.assign(
      { PropertyName: "Reference", Value: nilai, MatchMode: mode },
      bentukDari(bentuk),
    );
  }

  function bodyDengan(entri) {
    const p = JSON.parse(templat.body);
    const kunci = Array.isArray(p.Filters)
      ? "Filters"
      : Array.isArray(p.filters)
        ? "filters"
        : "Filters" in p
          ? "Filters"
          : "filters";
    if (!Array.isArray(p[kunci])) p[kunci] = [];
    // Idempotent, sama seperti injectFilters(): buang filter milik ekstensi dulu.
    p[kunci] = p[kunci].filter((f) => {
      if (!f) return false;
      const nama = f.PropertyName || f.propertyName || "";
      return !["Reference", "TaxInvoiceNumber"].includes(nama);
    });
    if (entri) p[kunci].push(entri);
    p.First = 0;
    p.Rows = CONFIG.rows;
    return JSON.stringify(p);
  }

  /**
   * Apa yang baris hasil katakan tentang nilai yang dicari:
   *   PERSIS       - semua Reference sama dengan nilai (pencocokan persis)
   *   AWALAN       - semua Reference diawali nilai (inilah yang dicari)
   *   MENGANDUNG   - semua Reference memuat nilai (contains, bukan awalan)
   *   TIDAK_COCOK  - ada baris yang tidak memuat nilai sama sekali (filter diabaikan)
   *   KOSONG       - 0 baris
   * Baris tanpa Reference diabaikan; baris ber-Reference lain MEMBATALKAN.
   */
  function klasifikasi(rows, nilai) {
    if (!Array.isArray(rows) || rows.length === 0) return "KOSONG";
    const target = String(Array.isArray(nilai) ? nilai[0] : nilai).toUpperCase();
    const refs = rows.map((r) => String((r && r.Reference) || "").trim()).filter(Boolean);
    if (!refs.length) return "TANPA_REFERENSI";
    const semua = (f) => refs.every((r) => f(r.toUpperCase()));
    if (semua((r) => r === target)) return "PERSIS";
    if (semua((r) => r.startsWith(target))) return "AWALAN";
    if (semua((r) => r.includes(target))) return "MENGANDUNG";
    return "TIDAK_COCOK";
  }

  // ── Memuat template dari grid ────────────────────────────────────────────
  async function tunggu(pred, batasMs) {
    const batas = performance.now() + batasMs;
    while (performance.now() < batas) {
      if (pred()) return true;
      await tidur(150);
    }
    return !!pred();
  }

  function kotakCariReferensi() {
    return (
      document.getElementById("ch-toolbar-filter-reference") ||
      document.getElementById("ch-grid-filter-reference")
    );
  }

  async function muatTemplat() {
    const input = kotakCariReferensi();
    if (!input) {
      diag.catatan.push(
        "Kolom Cari Referensi Cindieh tidak ada di halaman ini - pastikan ekstensi aktif di grid e-Faktur.",
      );
      return false;
    }
    const nilaiSemula = input.value;
    console.log(
      "%c[Cindieh/diag] filter referensi dikosongkan sekali untuk mengambil template request grid...",
      "color:#888",
    );
    input.value = "";
    input.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true, cancelable: true }));
    const dapatTemplate = await tunggu(() => templat.ada, CONFIG.timeoutMs);
    // Baris acuan datang dari respons yang sama; beri waktu sebentar lagi.
    if (dapatTemplate) await tunggu(() => templat.referensi !== null || templat.baris === 0, 8000);
    // Kembalikan yang tadi diketik pengguna, tanpa memicu pencarian lagi.
    if (input && nilaiSemula) input.value = nilaiSemula;
    return dapatTemplate;
  }

  // ── Satu probe ───────────────────────────────────────────────────────────
  async function ukur(nilai, mode, label, acuan, bentuk) {
    const r = await requestApi(
      templat.url,
      templat.headers,
      bodyDengan(entriFilter(nilai, mode, bentuk)),
      CONFIG.timeoutMs,
    );
    const hasil = {
      label,
      mode,
      nilai,
      nilaiTeks: nilaiTeks(nilai),
      baris: typeof r.baris === "number" ? r.baris : null,
      kelas: klasifikasi(r.rows, acuan),
      status: r.status,
      ms: bulat(r.durasiMs),
      timeout: !!r.timeout,
      contoh: (r.rows || []).slice(0, 2).map((row) => String((row && row.Reference) || "")),
      error: r.error || null,
    };
    diag.hasil.push(hasil);
    console.log(
      `%c[Cindieh/diag] ${label} · ${mode} · ${JSON.stringify(hasil.nilaiTeks)} -> ` +
        `${hasil.baris === null ? "?" : hasil.baris} baris · ${hasil.kelas} · ${hasil.ms} ms` +
        (hasil.error ? ` · ${hasil.error}` : ""),
      "color:#888",
    );
    return hasil;
  }

  // ── Kebenaran tanah: filter kolom milik portal ────────────────────────────
  let tungguLanjut = null;
  diag.lanjut = function lanjut() {
    if (tungguLanjut) tungguLanjut();
  };

  function tungguFilterPortal(batasMs) {
    const awal = diag.portal.length;
    return new Promise((resolve) => {
      let selesai = false;
      let jam = null;
      let detik = 0;
      const akhiri = (sebab) => {
        if (selesai) return;
        selesai = true;
        if (jam) clearInterval(jam);
        tungguLanjut = null;
        resolve(sebab);
      };
      tungguLanjut = () => akhiri("dilewati");
      jam = setInterval(() => {
        if (diag.portal.length > awal) {
          akhiri("tertangkap");
          return;
        }
        detik += 1;
        if (detik % 20 === 0) {
          console.log(
            `%c[Cindieh/diag] masih menunggu ${detik} dtk · ketik awalan di filter kolom Referensi milik PORTAL ` +
              "(ikon corong di header kolom), atau jalankan __cindiehRefPrefix.lanjut() untuk melewati.",
            "color:#888",
          );
        }
      }, 1000);
      setTimeout(() => akhiri("timeout"), batasMs);
    });
  }

  /** Entri filter portal yang masih segar dan menyebut awalan yang kita uji. */
  function portalSegar(prefix) {
    const batas = Date.now() - 10 * 60 * 1000;
    const cocok = diag.portal.filter((p) => p.t >= batas && p.entri.some((e) => nilaiTeks(e.Value ?? e.value).toUpperCase().startsWith(prefix)));
    return cocok.length ? cocok[cocok.length - 1] : null;
  }

  async function ujiFilterPortal(awal) {
    const jumlahAwal = diag.portal.length;
    const segar = portalSegar(awal);

    if (segar) {
      console.log(
        "%c[Cindieh/diag] filter Referensi portal sudah tertangkap lebih awal - memakainya langsung, tidak perlu mengetik ulang.",
        "color:#888",
      );
    } else {
      console.group("%cFILTER KOLOM MILIK PORTAL", "color:#0a7;font-weight:bold");
      console.log(
        "Sekarang tolong ketik awalan yang sama (%s) di filter kolom Referensi MILIK PORTAL:\n" +
          "  - cari ikon corong/filter di header kolom Referensi pada tabel portal (bukan kotak Cindieh),\n" +
          "  - ketik %s, lalu Enter / klik tombol terapkan.\n" +
          "Skrip merekam body request yang dikirim portal sendiri, lalu memutarnya ulang apa adanya.\n" +
          "Lewati bagian ini dengan  __cindiehRefPrefix.lanjut()  .",
        awal,
        awal,
      );
      console.groupEnd();
    }

    const sebab = segar ? "sudah tertangkap" : await tungguFilterPortal(CONFIG.tungguPortalMs);
    const baru = segar ? [segar] : diag.portal.slice(jumlahAwal);
    const p = baru[baru.length - 1];
    if (!p) {
      return { sebab, ada: false };
    }
    console.log("%c[Cindieh/diag] entri filter milik portal:", "color:#0a7", p.entri);
    // Putar ulang body milik portal APA ADANYA: kalau ini mengembalikan baris,
    // portalnya memang masih punya jalur prefix di server.
    const r = await requestApi(p.url, p.headers, p.body, CONFIG.timeoutMs);
    const hasil = {
      label: "body portal (apa adanya)",
      portal: true,
      mode: p.entri.map((e) => e.MatchMode || e.matchMode).join("|"),
      nilai: p.entri.map((e) => e.Value ?? e.value),
      nilaiTeks: p.entri.map((e) => nilaiTeks(e.Value ?? e.value)).join("|"),
      baris: typeof r.baris === "number" ? r.baris : null,
      kelas: klasifikasi(r.rows, awal),
      status: r.status,
      ms: bulat(r.durasiMs),
      timeout: !!r.timeout,
      contoh: (r.rows || []).slice(0, 2).map((row) => String((row && row.Reference) || "")),
      error: r.error || null,
    };
    diag.hasil.push(hasil);
    console.log(
      `%c[Cindieh/diag] putar ulang body portal -> ${hasil.baris === null ? "?" : hasil.baris} baris · ${hasil.kelas} · ${hasil.ms} ms`,
      "color:#888",
    );
    return { sebab, ada: true, entri: p.entri, hasil };
  }

  // ── Laporan ──────────────────────────────────────────────────────────────
  function lapor(referensi, prefix, portalUji) {
    console.group("%cHASIL PENGUKURAN", "color:#0a7;font-weight:bold");
    console.table(
      diag.hasil.map((h) => ({
        kandidat: h.label,
        mode: h.mode,
        nilai: h.nilaiTeks,
        baris: h.baris,
        kelas: h.kelas,
        contoh: h.contoh.join(" | "),
        ms: h.ms,
        error: h.error || "",
      })),
    );

    const kontrol = diag.hasil.find((h) => h.label === "kontrol" && h.baris > 0 && h.kelas === "PERSIS");
    const sapuan = diag.hasil.filter((h) => !h.portal && h.label !== "kontrol");
    const awalan = sapuan.filter((h) => h.baris > 0 && h.kelas === "AWALAN");
    const mengandung = sapuan.filter((h) => h.kelas === "MENGANDUNG");
    const temuan = [];

    temuan.push(
      `Acuan: "${referensi}" · awalan uji: "${prefix}"` +
        (templat.kunciReferensi && templat.kunciReferensi.length
          ? ` · field mirip referensi di baris: ${templat.kunciReferensi.join(", ")}`
          : "") +
        ".",
    );

    if (!kontrol) {
      temuan.push(
        'KONTROL GAGAL: "equals" + kode lengkap pun tidak mengembalikan 1 baris yang persis. ' +
          "Referensi acuan tidak ada di grid/masa yang sedang tampil (atau sesi tidak berwenang), jadi sapuan di atas tidak bisa ditafsirkan. " +
          "Isi CONFIG.referensi dengan kode LENGKAP yang Anda tahu ada, lalu jalankan ulang. Kalau di grid nilainya huruf kecil, set CONFIG.normalisasiHurufBesar = false.",
      );
    } else {
      temuan.push(
        `Kontrol hidup: "equals" + kode lengkap mengembalikan ${kontrol.baris} baris dalam ${kontrol.ms} ms - endpoint, sesi, dan field Reference masih benar.`,
      );
    }

    // 1. Ada jalur SATU REQUEST untuk awalan?
    if (awalan.length) {
      const menang = awalan[0];
      diag.rekomendasi = {
        jalur: "satu-request",
        mode: menang.mode,
        nilai: menang.nilai,
        baris: menang.baris,
        ms: menang.ms,
        entri: entriFilter(menang.nilai, menang.mode),
      };
      temuan.push(
        `ADA JALUR PREFIX SATU REQUEST: kandidat "${menang.label}" (mode "${menang.mode}", Value ${JSON.stringify(menang.nilaiTeks)}) ` +
          `mengembalikan ${menang.baris} baris yang semuanya diawali "${prefix}" dalam ${menang.ms} ms.`,
      );
      const kalah = sapuan.filter((h) => h.baris === 0);
      if (kalah.length) {
        temuan.push(
          `${kalah.length} kandidat lain mengembalikan 0 baris (${kalah.map((h) => h.label).join(", ")}) - jadi penyebabnya bukan kolom/mode secara umum, melainkan bentuk nilai yang diterima.`,
        );
      }
    } else if (mengandung.length) {
      const satu = mengandung[0];
      diag.rekomendasi = {
        jalur: "contains-lambat",
        mode: satu.mode,
        nilai: satu.nilai,
        baris: satu.baris,
        ms: satu.ms,
        entri: entriFilter(satu.nilai, satu.mode),
      };
      temuan.push(
        `Tidak ada kandidat yang mencocokkan AWALAN. Yang hidup justru pencocokan MENGANDUNG: "${satu.label}" ` +
          `mengembalikan ${satu.baris} baris dalam ${satu.ms} ms - hasilnya memuat "${prefix}", bukan diawali. ` +
          "Mode itu dulu bisa 0,2-96,9 detik pada data yang sama (ADR-0011), jadi memakainya sebagai jalur utama berarti mengembalikan tunggu yang ADR-0012 hapus.",
      );
    } else if (kontrol) {
      temuan.push(
        "Tidak ada satu pun kandidat yang mengembalikan baris untuk awalan, padahal kontrol hidup. " +
          "Artinya jalur prefix di server memang sudah tidak ada - bukan soal ejaan mode, wildcard, atau bentuk nilai.",
      );
    }

    // 2. Apa yang dikirim portal sendiri? Ini yang menentukan langkah berikutnya.
    if (portalUji && portalUji.ada) {
      const e = portalUji.entri[0] || {};
      const modePortal = e.MatchMode || e.matchMode || "(tanpa MatchMode)";
      temuan.push(
        `Filter kolom milik PORTAL mengirim: ${JSON.stringify(portalUji.entri)}. ` +
          `Diputar ulang apa adanya -> ${portalUji.hasil.baris === null ? "?" : portalUji.hasil.baris} baris · ${portalUji.hasil.kelas} · ${portalUji.hasil.ms} ms.`,
      );
      if (portalUji.hasil.kelas === "AWALAN") {
        diag.rekomendasi = {
          jalur: "tiru-portal",
          mode: modePortal,
          nilai: e.Value ?? e.value,
          bendera: Object.keys(e).filter((k) => !["PropertyName", "Value", "MatchMode"].includes(k)),
          baris: portalUji.hasil.baris,
          ms: portalUji.hasil.ms,
          entri: e,
        };
        temuan.push(
          "PORTAL MASIH BISA MENCARI AWALAN. Entri di atas adalah kosakata yang dihormati server: tiru PERSIS - nama properti, " +
            "mode, dan bendera tambahannya - karena itulah satu-satunya kombinasi yang terbukti bekerja hari ini.",
        );
      } else if (portalUji.hasil.baris > 0) {
        temuan.push(
          "Filter portal sendiri TIDAK mencocokkan awalan (lihat kolom kelas). Jadi portalnya juga tidak lagi bisa mencari awalan lewat server - " +
            "fitur ini bukan milik Cindieh yang rusak, melainkan kemampuan server yang hilang.",
        );
      }
    } else if (portalUji) {
      temuan.push(
        `Filter kolom milik portal TIDAK mengirim request ke server dalam ${Math.round(CONFIG.tungguPortalMs / 1000)} detik ` +
          `(sebab: ${portalUji.sebab}). Dua kemungkinan: portalnya menyaring di browser (client-side), atau Anda melewati bagian itu. ` +
          "Kalau portalnya menyaring di browser, server memang tidak punya jalur prefix lagi - dan satu-satunya cara mempertahankan " +
          'pencarian awalan adalah menyaring hasil di sisi klien: ambil baris dengan filter masa/tahun saja, lalu cocokkan awalan sendiri. ' +
          "Itu bukan satu request, jadi anggaran di RATE_LIMITING.md harus ikut dihitung ulang sebelum diputuskan.",
      );
    }

    console.group("%cKESIMPULAN", "color:#0a7;font-weight:bold");
    temuan.forEach((t, i) => console.log(`${i + 1}. ${t}`));
    if (diag.rekomendasi) {
      console.log("");
      console.log("%c  PUTUSAN: " + diag.rekomendasi.jalur, "color:#0a7;font-weight:bold");
      console.log("%c  entri filter = " + JSON.stringify(diag.rekomendasi.entri), "color:#0a7;font-weight:bold");
      console.log("");
      console.log("  Salin blok ini; itulah dasar perubahan di src/content/.");
    }
    console.groupEnd();
    console.groupEnd();
    diag.temuan = temuan;
    return temuan;
  }

  // ── Alur utama ───────────────────────────────────────────────────────────
  diag.jalankan = async function jalankan() {
    diag.hasil = [];
    diag.rekomendasi = null;
    diag.temuan = [];

    if (!templat.ada && CONFIG.muatTemplat) await muatTemplat();
    if (!templat.ada) {
      console.warn(
        "[Cindieh/diag] Belum ada request grid yang tertangkap. Pastikan tabel e-Faktur sudah tampil " +
          "(dan kolom Cari Referensi Cindieh ada), lalu jalankan __cindiehRefPrefix.jalankan() lagi.",
      );
      return null;
    }

    const referensiMentah = String(CONFIG.referensi || templat.referensi || "").trim();
    if (!referensiMentah) {
      console.warn(
        "[Cindieh/diag] Tidak ada kode referensi acuan: grid sedang kosong. Isi CONFIG.referensi " +
          'dengan kode LENGKAP yang Anda tahu ada (mis. "B5-0102/12/26"), lalu jalankan ulang.',
      );
      return null;
    }
    const referensi = CONFIG.normalisasiHurufBesar ? referensiMentah.toUpperCase() : referensiMentah;
    const prefix = referensi.slice(0, Math.min(CONFIG.panjangPrefix, referensi.length));

    console.log(
      `%c[Cindieh/diag] mulai · acuan "${referensi}" · awalan "${prefix}" · kontrol + ${CONFIG.kandidat.length} kandidat`,
      "color:#0a7;font-weight:bold",
    );

    // 1. Kontrol: kode LENGKAP + "equals" - bukti endpoint/sesi/field masih hidup.
    await ukur(referensi, CONFIG.modeKontrol, "kontrol", referensi);
    await jeda();

    // 2. Sapuan jalan prefix satu-request.
    for (const k of CONFIG.kandidat) {
      await ukur(k.nilai(prefix), k.mode, k.label, prefix, k.bentuk);
      await jeda();
    }

    // 3. Kebenaran tanah: apa yang portal sendiri kirim untuk awalan yang sama?
    const portalUji = await ujiFilterPortal(prefix);

    const temuan = lapor(referensi, prefix, portalUji);
    pulihkan();
    return temuan;
  };

  // ── Boot ─────────────────────────────────────────────────────────────────
  if (window.__cindiehRefPrefix && window.__cindiehRefPrefix !== diag && window.__cindiehRefPrefix.pulihkan) {
    window.__cindiehRefPrefix.pulihkan();
  }
  pasangPerekam();
  console.log(
    "%c[Cindieh] Skrip diagnostik jalur prefix Referensi aktif.",
    "color:#0a7;font-weight:bold",
  );
  void diag
    .jalankan()
    .catch((err) => console.error("[Cindieh/diag] gagal:", err))
    .finally(() => pulihkan());
})();
