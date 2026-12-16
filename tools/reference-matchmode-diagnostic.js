/* ============================================================================
 * Cindieh — DIAGNOSTIK MODE FILTER REFERENSI  (tempel di DevTools Console)
 * ----------------------------------------------------------------------------
 * PERTANYAAN
 *   Setelah portal Coretax diperbarui, pencarian Referensi hanya menemukan
 *   baris bila kode LENGKAP diketik (mis. "B5-0102/12/26"). Awalan seperti
 *   "B5" atau "B5-0102" mengembalikan 0 baris. Kenapa?
 *
 * DUA DUGAAN YANG DIUJI DI SINI, DENGAN REQUEST NYATA KE SERVER
 *   1. Kosakata MatchMode berubah. Ekstensi mengirim "startswith" (huruf kecil,
 *      gaya Kendo). Portalnya PrimeNG - kelas DOM-nya p-column-filter,
 *      p-inputtext, pi pi-search - dan PrimeNG menamai mode itu "startsWith".
 *      Backend yang baru bisa jadi mem-parse nama mode secara ketat, lalu
 *      diam-diam jatuh ke pencocokan PERSIS untuk nama yang tidak dikenalnya.
 *      Itu persis gejala yang dilaporkan: kode lengkap ketemu, awalan tidak.
 *   2. Bentuk entri filternya berubah. Ekstensi menulis
 *      { CaseSensitive: false, AsString: false }, sementara entri milik portal
 *      sendiri membawa { CaseSensitive: true } (kadang tanpa AsString). Kalau
 *      backend baru mulai MENGHORMATI AsString, "AsString: false" bisa berarti
 *      "bandingkan sebagai nilai, bukan string" = pencocokan persis.
 *
 *   Keduanya diuji silang: 3 bentuk entri x 3 ejaan mode awalan, ditambah
 *   "equals" dengan kode LENGKAP sebagai kontrol - kombinasi yang menurut
 *   laporan masih bekerja. Kalau awalan cocok di satu kombinasi saja, kombinasi
 *   itulah jawabannya, dan blok KESIMPULAN menyebut nilai yang harus dipakai
 *   kode (src/content/reference-search.ts).
 *
 *   "contains" sengaja TIDAK diuji: pada data yang sama mode itu pernah
 *   berjalan lebih dari satu menit (ADR-0012), dan skrip ini tidak boleh
 *   menyandera jendela console selama itu. Mode itu juga bukan kandidat
 *   perbaikan: Cindieh sengaja berhenti mengirimnya.
 *
 * CARA PAKAI
 *   1. Buka grid e-Faktur PPN Keluaran (atau PPN Masukan) di portal Coretax
 *      dan pastikan tabelnya sudah pernah tampil.
 *   2. (Opsional) isi CONFIG.referensi dengan kode LENGKAP yang Anda tahu ada
 *      di grid, mis. "B5-0102/12/26". Kosong = skrip mengambilnya sendiri dari
 *      baris pertama yang muncul setelah filter dikosongkan.
 *   3. DevTools -> Console -> tempel seluruh isi file ini -> Enter.
 *   4. Tunggu blok KESIMPULAN, lalu salin seluruh blok itu.
 *
 * YANG DILAKUKAN SKRIP (dan yang tidak)
 *   - Mengosongkan kolom "Cari Referensi" Cindieh SATU kali lalu menekan
 *     Enter, supaya ada template request grid DAN satu baris nyata sebagai
 *     acuan. Grid reload sekali; setelah itu halaman tidak diubah lagi.
 *   - Mengirim request uji dari iframe same-origin yang bersih, jadi request
 *     itu TIDAK melewati patch XHR/fetch Cindieh: yang diukur murni server DJP.
 *   - Selalu berurutan, tidak pernah paralel, dengan jeda CONFIG.jedaMs
 *     (bawaan 700 ms, tidak pernah lebih kecil dari 500 ms) - pola yang sama
 *     dengan tools/masa-batch-diagnostic.js dan RATE_LIMITING.md.
 *   - Hanya membaca data milik sesi login sendiri. Header Authorization/Cookie
 *     dipakai ulang untuk request uji tetapi TIDAK PERNAH dicetak.
 *
 * PERINTAH MANUAL
 *   __cindiehRefMode.jalankan()        ulangi seluruh pengukuran
 *   __cindiehRefMode.hasil             data mentah (JSON)
 *   __cindiehRefMode.rekomendasi       hasil putusan (atau null)
 *   __cindiehRefMode.pulihkan()        lepas semua patch skrip
 * ========================================================================== */

(() => {
  "use strict";

  // ── Konfigurasi (boleh diubah sebelum menjalankan) ───────────────────────
  const CONFIG = {
    /** Kode referensi LENGKAP yang dijadikan acuan. Kosong = ambil dari grid. */
    referensi: "",
    /** Panjang awalan yang disapu (mode awalan diuji dengan nilai ini). */
    panjangPrefix: 6,
    /** Awalan kedua, hanya untuk mengonfirmasi kombinasi yang menang. */
    panjangPrefixKedua: 9,
    /**
     * Ejaan MatchMode yang diuji, berurutan. Yang pertama adalah dugaan
     * terkuat (ejaan PrimeNG), yang kedua ejaan yang dikirim kode hari ini,
     * yang ketiga ejaan PascalCase milik backend .NET.
     */
    modes: ["startsWith", "startswith", "StartsWith"],
    /** Mode kontrol: kode lengkap di bawah "equals" - kombinasi yang masih bekerja. */
    modeKontrol: "equals",
    /** Bentuk entri filter yang diuji silang dengan setiap mode. */
    bentuk: {
      /** Yang dikirim src/content/grid-request.ts hari ini (filterEntry). */
      ekstensi: { CaseSensitive: false, AsString: false },
      /** Gaya entri milik portal sendiri (lihat src/tests/__mocks__/grid-requests.ts). */
      portal: { CaseSensitive: true },
      /** Gaya portal + AsString: true - kalau backend baru menghormati AsString. */
      asString: { CaseSensitive: true, AsString: true },
    },
    /** Rows per request uji (10 = default grid portal). */
    rows: 10,
    /** Jeda antar request uji (ms). Tidak pernah dikurangi otomatis. */
    jedaMs: 700,
    /** Timeout satu request uji (ms). */
    timeoutMs: 60000,
    /** Kosongkan kolom Cari Referensi sekali di awal untuk mengambil template. */
    muatTemplat: true,
    /**
     * Tiru main.ts, yang mengirim value.toUpperCase(). Kalau di grid referensi
     * ternyata ditampilkan huruf kecil, set false - server-nya case-sensitive,
     * jadi normalisasi yang salah akan membuat SEMUA probe 0 baris.
     */
    normalisasiHurufBesar: true,
  };

  // ── State ────────────────────────────────────────────────────────────────
  const diag = {
    versi: "1.0.0",
    config: CONFIG,
    hasil: [],
    rekomendasi: null,
    catatan: [],
  };
  window.__cindiehRefMode = diag;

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

  // ── Rekaman request & respons ────────────────────────────────────────────
  // Patch skrip ini dipasang PALING LUAR: portal memanggil kita dulu, lalu patch
  // Cindieh. Jadi yang terekam adalah body ORIGINAL milik portal (tanpa filter
  // Reference suntikan ekstensi) - tepat sebagai template request uji.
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
    templat.ada = true;
    templat.url = url;
    templat.headers = Object.assign({}, headers);
    templat.body = body;
    diag.catatan.push(`Template request diambil dari ${pathOf(url)}.`);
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

  function requestApi(url, headers, body) {
    const { win } = realmBersih();
    const XHRc = win.XMLHttpRequest;
    return new Promise((resolve) => {
      const t0 = performance.now();
      const xhr = new XHRc();
      const selesai = (hasil) =>
        resolve(Object.assign({ url, durasiMs: performance.now() - t0 }, hasil));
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
        selesai({ status: 0, error: String((e && e.message) || e) });
        return;
      }
      xhr.timeout = CONFIG.timeoutMs;
      xhr.onload = () => {
        const info = payloadDari(xhr.responseText) || {};
        const ok = xhr.status >= 200 && xhr.status < 300;
        selesai({
          status: xhr.status,
          baris: info.baris,
          rows: info.rows,
          error: ok ? null : `HTTP ${xhr.status}`,
        });
      };
      xhr.onerror = () => selesai({ status: 0, error: "network error" });
      xhr.ontimeout = () => selesai({ status: 0, error: `timeout > ${CONFIG.timeoutMs} ms` });
      try {
        xhr.send(body);
      } catch (e) {
        selesai({ status: 0, error: String((e && e.message) || e) });
      }
    });
  }

  // ── Body request: tiru injectFilters() milik ekstensi ────────────────────
  function entriFilter(nilai, mode, namaBentuk) {
    return Object.assign(
      { PropertyName: "Reference", Value: nilai, MatchMode: mode },
      CONFIG.bentuk[namaBentuk] || {},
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
   * Benarkah filter ini mencocokkan AWALAN? Hanya kalau ada baris dan setiap
   * baris berisi Reference yang diawali nilai itu. Baris tanpa Reference
   * diabaikan (sebagian baris memang tidak punya), tetapi baris yang berisi
   * Reference lain MEMBATALKAN - itu tanda filter tidak diterapkan.
   */
  function cocokAwalan(rows, nilai) {
    if (!Array.isArray(rows) || rows.length === 0) return false;
    const atas = String(nilai).toUpperCase();
    const terisi = rows.map((r) => String((r && r.Reference) || "").trim()).filter(Boolean);
    if (!terisi.length) return false;
    return terisi.every((r) => r.toUpperCase().startsWith(atas));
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
    console.log(
      '%c[Cindieh/diag] filter referensi dikosongkan sekali untuk mengambil template request grid...',
      "color:#888",
    );
    input.value = "";
    input.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true, cancelable: true }));
    const dapatTemplate = await tunggu(() => templat.ada, CONFIG.timeoutMs);
    // Baris acuan datang dari respons yang sama; beri waktu sebentar lagi.
    if (dapatTemplate) await tunggu(() => templat.referensi !== null || templat.baris === 0, 8000);
    return dapatTemplate;
  }

  // ── Satu probe ───────────────────────────────────────────────────────────
  async function ukur(nilai, mode, namaBentuk) {
    const r = await requestApi(templat.url, templat.headers, bodyDengan(entriFilter(nilai, mode, namaBentuk)));
    const hasil = {
      bentuk: namaBentuk,
      mode,
      nilai,
      panjang: String(nilai).length,
      baris: typeof r.baris === "number" ? r.baris : null,
      cocok: cocokAwalan(r.rows, nilai),
      status: r.status,
      ms: bulat(r.durasiMs),
      contoh: (r.rows || []).slice(0, 2).map((row) => String((row && row.Reference) || "")),
      error: r.error || null,
    };
    diag.hasil.push(hasil);
    console.log(
      `%c[Cindieh/diag] ${namaBentuk} · ${mode} · "${nilai}" -> ` +
        `${hasil.baris === null ? "?" : hasil.baris} baris · cocok=${hasil.cocok} · ${hasil.ms} ms` +
        (hasil.error ? ` · ${hasil.error}` : ""),
      "color:#888",
    );
    return hasil;
  }

  // ── Laporan ──────────────────────────────────────────────────────────────
  function lapor(referensi, prefix) {
    console.group("%cHASIL PENGUKURAN", "color:#0a7;font-weight:bold");
    console.table(
      diag.hasil.map((h) => ({
        bentuk: h.bentuk,
        mode: h.mode,
        nilai: h.nilai,
        baris: h.baris,
        cocok: h.cocok,
        "contoh Reference": h.contoh.join(" | "),
        ms: h.ms,
        error: h.error || "",
      })),
    );

    const kontrol = diag.hasil.filter((h) => h.mode === CONFIG.modeKontrol && h.baris > 0 && h.cocok);
    const kandidat = diag.hasil.filter((h) => h.mode !== CONFIG.modeKontrol && h.baris > 0 && h.cocok);
    const temuan = [];

    temuan.push(
      `Acuan: "${referensi}"${templat.kunciReferensi && templat.kunciReferensi.length ? ` · field mirip referensi di baris: ${templat.kunciReferensi.join(", ")}` : ""}.`,
    );

    if (!kontrol.length) {
      temuan.push(
        'KONTROL GAGAL: "equals" + kode lengkap pun 0 baris. Referensi acuan tidak ada di grid/masa yang sedang tampil (atau sesi tidak berwenang). ' +
          "Isi CONFIG.referensi dengan kode yang Anda tahu ada, lalu jalankan ulang - tanpa kontrol yang hidup, hasil sapuan tidak bisa ditafsirkan. " +
          "Kalau di grid nilai referensinya huruf kecil, set CONFIG.normalisasiHurufBesar = false lebih dulu (server-nya case-sensitive).",
      );
    } else {
      temuan.push(
        `Kontrol hidup: "equals" + kode lengkap mengembalikan ${kontrol[0].baris} baris pada bentuk "${kontrol[0].bentuk}" - endpoint, sesi, dan field Reference masih benar.`,
      );
    }

    if (kandidat.length) {
      const menang = kandidat[0];
      const modeBerubah = menang.mode !== "startswith";
      const bentukBerubah = menang.bentuk !== "ekstensi";
      diag.rekomendasi = {
        mode: menang.mode,
        bentuk: menang.bentuk,
        entri: entriFilter(prefix, menang.mode, menang.bentuk),
        modeBerubah,
        bentukBerubah,
        konfirmasi: menang.konfirmasi || null,
        baris: menang.baris,
        ms: menang.ms,
      };
      temuan.push(
        `Awalan "${menang.nilai}" cocok pada mode "${menang.mode}" + bentuk "${menang.bentuk}" ` +
          `(${menang.baris} baris, ${menang.ms} ms).` +
          (menang.konfirmasi
            ? ` Dikonfirmasi pada awalan lebih panjang "${menang.konfirmasi.nilai}": ${menang.konfirmasi.baris ?? "?"} baris, cocok=${menang.konfirmasi.cocok}.`
            : ""),
      );
      temuan.push(
        `Penyebabnya: ${modeBerubah && bentukBerubah ? "ejaan mode DAN bentuk entri" : modeBerubah ? "EJAAN MODE (bentuk entri lama masih sah)" : bentukBerubah ? "BENTUK ENTRI (ejaan mode lama masih sah)" : "tidak ada - kombinasi lama masih bekerja; ulangi dengan awalan lain untuk memastikan"}.`,
      );
      const gagal = diag.hasil.filter(
        (h) => h !== menang && h.mode !== CONFIG.modeKontrol && h.baris === 0,
      );
      if (gagal.length) {
        temuan.push(
          `${gagal.length} kombinasi lain mengembalikan 0 baris untuk awalan - jadi 0 baris BUKAN bukti referensi tidak ada, melainkan bukti kombinasi itu tidak dicocokkan oleh server.`,
        );
      }
    } else if (kontrol.length) {
      diag.rekomendasi = null;
      temuan.push(
        "Tidak ada satu pun kombinasi awalan yang mencocokkan, padahal kontrol hidup. Artinya mode/ejaan bukan penyebabnya: " +
          "makna kolom Reference kemungkinan berubah (mis. server membandingkan pada field lain atau nilai tersimpan berbeda dari yang tampil). " +
          "Langkah berikutnya: pakai filter kolom milik portal sendiri pada Referensi (matikan dulu Cindieh untuk halaman ini), lalu rekam body request-nya - " +
          "entri itulah yang mendefinisikan mode dan field yang dihormati server.",
      );
    }

    console.group("%cKESIMPULAN", "color:#0a7;font-weight:bold");
    temuan.forEach((t, i) => console.log(`${i + 1}. ${t}`));
    if (diag.rekomendasi) {
      console.log("");
      console.log(
        `%c  REFERENCE_FAST_MATCH_MODE = ${JSON.stringify(diag.rekomendasi.mode)}`,
        "color:#0a7;font-weight:bold",
      );
      console.log(
        `%c  bentuk entri            = ${JSON.stringify(diag.rekomendasi.entri)}`,
        "color:#0a7;font-weight:bold",
      );
      console.log("");
      console.log("  Salin dua baris di atas: itulah satu-satunya perubahan yang dibutuhkan kode.");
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
          "(dan kolom Cari Referensi Cindieh ada), lalu jalankan __cindiehRefMode.jalankan() lagi.",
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
    const prefixKedua = referensi.slice(0, Math.min(CONFIG.panjangPrefixKedua, referensi.length));

    console.log(
      `%c[Cindieh/diag] mulai · acuan "${referensi}" · awalan "${prefix}"` +
        `${prefixKedua !== prefix ? ` dan "${prefixKedua}"` : ""} · ${Object.keys(CONFIG.bentuk).length} bentuk x ${CONFIG.modes.length} mode`,
      "color:#0a7;font-weight:bold",
    );

    // 1. Kontrol: kode LENGKAP + "equals" - bukti endpoint/sesi/field masih hidup.
    for (const namaBentuk of Object.keys(CONFIG.bentuk)) {
      await ukur(referensi, CONFIG.modeKontrol, namaBentuk);
      await jeda();
    }

    // 2. Sapuan: mode awalan x bentuk entri, pada awalan pendek.
    for (const mode of CONFIG.modes) {
      for (const namaBentuk of Object.keys(CONFIG.bentuk)) {
        await ukur(prefix, mode, namaBentuk);
        await jeda();
      }
    }

    // 3. Konfirmasi kombinasi yang menang pada awalan yang lebih panjang.
    const menang = diag.hasil.find((h) => h.mode !== CONFIG.modeKontrol && h.baris > 0 && h.cocok);
    if (menang && prefixKedua !== prefix) {
      const ulang = await ukur(prefixKedua, menang.mode, menang.bentuk);
      menang.konfirmasi = { nilai: prefixKedua, baris: ulang.baris, cocok: ulang.cocok };
      await jeda();
    }

    const temuan = lapor(referensi, prefix);
    pulihkan();
    return temuan;
  };

  // ── Boot ─────────────────────────────────────────────────────────────────
  if (window.__cindiehRefMode && window.__cindiehRefMode !== diag && window.__cindiehRefMode.pulihkan) {
    window.__cindiehRefMode.pulihkan();
  }
  pasangPerekam();
  console.log(
    "%c[Cindieh] Skrip diagnostik mode filter Referensi aktif.",
    "color:#0a7;font-weight:bold",
  );
  void diag
    .jalankan()
    .catch((err) => console.error("[Cindieh/diag] gagal:", err))
    .finally(() => pulihkan());
})();
