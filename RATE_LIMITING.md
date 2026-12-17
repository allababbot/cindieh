# Panduan & Rasionansi Pembatasan Kecepatan (Rate Limiting) Cindieh

Dokumen ini mencatat batasan kecepatan (*rate limiting*), jeda waktu (*delays*), dan toleransi kesalahan (*error handling*) yang diimplementasikan pada Cindieh untuk portal **DJP Coretax (`coretaxdjp.pajak.go.id`)**, serta alasan teknis di balik penetapan angka-angka tersebut.

> **Filosofi Produk**: Cindieh bukanlah alat penembus (*bypass*) atau pencarian data agresif, melainkan **Asisten Otomatisasi Alur Kerja (*Smart Workflow Automation*)**. Ekstensi ini menghemat waktu pengguna dengan mengotomatisasi proses manual pada **kecepatan maksimal yang diizinkan & aman** menurut batas UI/API Coretax.

---

## 1. Parameter Pembatasan dalam Kode

Berikut adalah konstanta dan jeda waktu yang diterapkan dalam kode ([`scraper-actions.ts`](src/content/scraper-actions.ts), [`scraper-install.ts`](src/content/scraper-install.ts), [`per-item.ts`](src/content/per-item.ts) & [`period-sweep.ts`](src/content/period-sweep.ts)). Referensi kode mengarah ke **nama fungsi/konstanta** (bukan nomor baris) agar tidak usang saat kode di-refactor. Keempat alur "satu per item" (halaman grid, Bukti Potong, e-Faktur, pencarian per faktur) berjalan di atas satu loop bersama ([`per-item.ts`](src/content/per-item.ts), [ADR-0034](docs/adr/0034-the-main-worlds-item-loops-share-one-loop.md)), sehingga jeda di bawah diukur di satu tempat:

| Fitur / Parameter | Nilai / Konfigurasi | Lokasi Kode | Keterangan |
|---|---|---|---|
| **Preset Kecepatan (popup)** | `×1` / `×2` / `×4` | [`scaleDelay()`](src/shared/extension-preferences.ts) | Preset *Normal* / *Hati-hati* / *Sabar* mengalikan **semua** jeda di bawah. Pengali selalu ≥ 1: pengaturan ini hanya bisa **memperlambat**, tidak pernah mempercepat. |
| **Batch Pagination e-Invoice** | `step = 500`, `delayMs = 100` | [`getPaginateConfig()`](src/content/scraper-actions.ts) | 500 data/req (menyesuaikan batas maks UI e-Invoice portal `500`). |
| **Batch Pagination SPT atau Returnsheets Portal** | `step = 1000`, `delayMs = 150` | [`getPaginateConfig()`](src/content/scraper-actions.ts) | 1.000 data/req (menyesuaikan batas maks UI Returnsheets PPN portal `1000`). |
| **Batch Pagination Bukti Potong (Withholding Slips)** | `step = 1000`, `delayMs = 100` | [`getPaginateConfig()`](src/content/scraper-actions.ts) | Sumber di luar e-Invoice dan SPT: `step` memakai batas atas `1000`, jeda kembali ke `100` ms (hanya SPT yang diperlambat ke `150` ms). |
| **Bulk PDF Download** | `delay(800)` (800 ms) | [`downloadBulkWithholdingPdf()`](src/content/scraper-actions.ts) & [`startPdfDownload()`](src/content/scraper-actions.ts) | Jeda 800 ms antar unduhan berkas PDF (e-Faktur & Bukti Potong). |
| **Scrape per Faktur Spesifik** | `delay(50)` (50 ms) | [`scrapeByInvoices()`](src/content/scraper-actions.ts) | Jeda 50 ms antar nomor faktur pada fitur pencarian dari daftar. |
| **Retry & Backoff Faktur** | `MAX_INVOICE_RETRIES = 2`, `BACKOFF_BASE_MS = 1000` | [`scrapeByInvoices()`](src/content/scraper-actions.ts) | Maks 2x retry dengan *linear backoff* (`1000ms`, `2000ms` = `BACKOFF_BASE_MS` × percobaan) jika request gagal. |
| **Request Timeout** | `TIMEOUT = 30000` (30 detik) | konstanta [`TIMEOUT`](src/content/scraper-install.ts) | Batas waktu maksimal tunggu respons XHR dari Coretax. |
| **Circuit Breaker** | `MAX_ERRORS = 3` | konstanta [`MAX_ERRORS`](src/content/scraper-install.ts), diukur di [`breakerTripped()`](src/content/per-item.ts) | Hentikan scraping otomatis jika terjadi 3 error berturut-turut. Aritmetika breaker hanya ada di satu tempat; batasnya tetap milik run tersebut. |
| **Recovery Delay** | `delay(2000)` (2 detik) | [`scrapePaginated()`](src/content/scraper-actions.ts) | Jeda pemulihan 2 detik jika terjadi 1 kali error sebelum mencoba lagi. Jeda ini **tidak** dikalikan preset kecepatan. |
| **Retry per Masa (ekspor setahun)** | `PERIOD_ATTEMPTS = 2`, `PERIOD_RETRY_DELAY_MS = 2000` | [`PERIOD_ATTEMPTS`](src/content/period-sweep.ts) | Satu masa yang gagal dicoba **satu kali lagi** setelah jeda 2 detik, tetap berurutan dan dibatalkan begitu run dihentikan. Satu percobaan tambahan jauh lebih ringan daripada satu tahun yang harus diulang dari awal (12 request). |
| **Pencarian Referensi** | 1 probe `equals` (Rows=10); bila meleset, pindai scope yang sedang tampil: halaman 500 baris, jeda `delayMs` yang sama seperti scraping, batas berhenti di sekitar `REFERENCE_SEARCH_MAX_SCANNED_ROWS` = 20.000 baris (±40 request; pemeriksaan berhenti antarhalaman, jadi halaman yang melewati batas tetap ditarik dan totalnya bisa mencapai 20.500 baris / 41 request), breaker 3 error berturut-turut; +1 request tampil milik portal. Baris scope yang sudah dipindai disimpan di memori selama `REFERENCE_SEARCH_SCAN_CACHE_TTL_MS` (60 detik) sehingga pencarian ulang pada scope yang sama hanya membayar probe | [`REFERENCE_SEARCH_MAX_SCANNED_ROWS`](src/content/reference-search.ts), [`REFERENCE_SEARCH_SCAN_CACHE_TTL_MS`](src/content/reference-search.ts), [`createReferenceSearch`](src/content/reference-search-run.ts) | Server tidak lagi menjawab pencocokan awalan pada `Reference` (fase 1+2, [`tools/README.md`](tools/README.md)) — hanya `equals` + kode lengkap yang masih hidup. Karena itu pencarian pertama mengirim probe persis; kode lengkap selesai di situ (1 request, paginasi server). Awalan dipindai di sisi klien dari baris yang sudah ditampilkan grid (filter masa/tahun portal tidak diubah), lalu cocokannya dilakukan di browser. Pindai yang sama dipakai ulang untuk awalan lain pada scope yang sama sampai TTL habis atau cache dibuang (filter berubah, scope grid berpindah, Run mulai, reset). Melewati batas berhenti dan dilaporkan sebagai hasil yang mungkin belum lengkap. Tidak pernah paralel; pencarian baru membatalkan yang sedang jalan (lihat [ADR-0046](docs/adr/0046-a-reference-search-scans-the-shown-scope-on-the-client.md)). |

> **Catatan Preset Kecepatan**: preset dari popup sengaja tidak bisa menaikkan kecepatan. Nilai `step` tidak pernah ikut berubah — preset hanya mengalikan jeda (batched pagination, unduhan PDF massal, dan pencarian per faktur), sehingga batas aman di dokumen ini tetap berlaku sebagai lantai, bukan sekadar nilai bawaan.

> **Catatan Eksekusi Sequential**: Seluruh eksekusi fetching bersifat berurutan (*serial/sequential*). Jeda `delayMs` (misal 100 ms) dihitung **setelah request sebelumnya selesai/berhasil diterima** dari server Coretax (`await request -> merge data -> await delay(100ms) -> request berikutnya`). Ekstensi tidak pernah mengirim request baru secara bersamaan/tumpang tindih (*no concurrent requests*).

> **Catatan Pencarian Referensi**: sejak portal diperbarui, server tidak lagi menjawab pencocokan awalan pada kolom `Reference` — semua ejaan mode awalan, wildcard, `like`, `contains`, dan bentuk list mengembalikan 0 baris, hanya `equals` + kode lengkap yang masih hidup (pengukuran fase 1+2 di [`tools/README.md`](tools/README.md)). Pencarian karena itu dua langkah (lihat [ADR-0046](docs/adr/0046-a-reference-search-scans-the-shown-scope-on-the-client.md)): satu probe `equals` (1 request, `TIMEOUT` ekstensi berlaku), dan bila meleset, pindai sisi klien atas scope yang sedang ditampilkan grid — halaman demi halaman dengan `step` 500 dan jeda yang sama seperti scraping, berhenti setelah mencapai `REFERENCE_SEARCH_MAX_SCANNED_ROWS` (20.000 baris; halaman terakhir yang melewati batas ikut ditarik) atau 3 error berturut-turut, lalu request tampil milik portal disajikan dari hasil pindai itu. Request tampil milik portal tetap 1 request seperti sebelumnya; yang baru adalah pindai di tengahnya, dan batasnya tertulis di tabel di atas, bukan dibiarkan terbuka. Baris hasil pindai disimpan di memori (satu scope, TTL 60 detik) sehingga pencarian awalan berikutnya di scope yang sama tidak memindai ulang; cache dibuang saat TTL habis, filter Referensi berubah lewat jalur lama, request grid portal tiba dengan scope berbeda, Run dimulai, reset, atau pencarian dibatalkan. Data bisa basi paling lama selama TTL itu. Pencarian tidak berjalan bersamaan dengan Run lain: pencarian baru membatalkan yang lama, dan Run yang mulai membatalkan pencarian.

---

## 2. Alasan & Dampak Jika Pembatasan Dinaikkan/Dihapus

### A. Deteksi Anomali WAF & API Gateway Coretax (*Payload Anomaly*)
* **Kondisi Normal UI**: Aplikasi web bawaan Coretax (Angular SPA) hanya mengirim request `Rows` sebanyak 10, 25, 50, atau 100 baris.
* **Risiko Pengubahan**: Mengubah `step` dari `1000` ke angka ekstrem seperti `5000` akan langsung ditandai oleh Web Application Firewall (WAF) Coretax sebagai lalu lintas bot/script non-standar.

### B. Validasi Schema & Batasan Server Backend (*Server Hard Cap*)
* Backend API Coretax memiliki aturan validasi parameter pagination. Pengiriman nilai `Rows` melebihi batas maksimal server dapat memicu penolakan **HTTP 400 Bad Request / 422 Unprocessable Entity**, atau pembatasan nilai (*truncation*) secara sepihak oleh backend server.

### C. Beban Database & Risiko Crash (*HTTP 504 / 500*)
* Setiap baris data faktur memuat puluhan bidang data terstruktur (NPWP, DPP, PPN, status, tanggal, dll.).
* Penarikan >1.000 data dalam 1 request memaksa database DJP melakukan operasi *join* & query massal yang sangat berat. Hal ini berisiko tinggi memicu **HTTP 504 Gateway Timeout** atau melumpuhkan layanan (*server crash*).

### D. Identitas Pengguna & Audit Logging DJP
* Setiap request yang dikirim Cindieh menggunakan header asli pengguna (`Authorization: Bearer <JWT_Token>`).
* JWT Token ini **memuat identitas pasti Wajib Pajak (NPWP, NIK, User ID, dan IP Address)**.
* Log server DJP mencatat secara presisi siapa yang mengirim request. Aktivitas agresif yang tidak ramah dapat memicu pemblokiran akun/IP (*HTTP 429 Too Many Requests*) atau pembekuan sesi login.

### E. Perlindungan Bagi Pengguna Lain (*Resource Allocation*)
* Coretax digunakan oleh jutaan Wajib Pajak secara bersamaan. Pembatasan kecepatan memastikan ekstensi tidak menyedot alokasi *bandwidth* dan CPU server secara serakah yang dapat mengganggu pengguna lain.

---

## 3. Faktor Real-World: Network Round-Trip Time (RTT) & Performa di Lapangan

Di kondisi riil/lapangan, jeda waktu nyata antar request sering kali terlihat mencapai **> 1 detik per halaman**, meskipun di dalam kode hanya diatur `delayMs = 100ms`.

Hal ini disebabkan oleh gabungan tiga komponen waktu utama:

$$\text{Total Waktu Nyata} = \underbrace{\text{delayMs}}_{\text{100 ms (Kode)}} + \underbrace{\text{Network RTT}}_{\text{\~200--500 ms (Jaringan)}} + \underbrace{\text{Server Processing Coretax}}_{\text{\~400--1.000 ms (Database DJP)}}$$

### Mengapa Mengurangi `delayMs` ke 50 ms Kurang Efektif?
* **Bottleneck Utama**: Hambatan terbesar waktu tunggu bukanlah jeda buatan kodingan (`delayMs`), melainkan waktu pemrosesan database backend Coretax dan latensi jaringan (*Network RTT*).
* **Efisiensi Rendah vs Risiko Tinggi**: Mengurangi delay dari `100ms` ke `50ms` hanya menghemat ~1 detik untuk 10.000 data, namun meningkatkan risiko penolakan *burst rate* oleh WAF Coretax hingga 2x lipat.
* **Fluktuasi Jam Sibuk**: Pada batas waktu pelaporan SPT/faktur (akhir bulan), waktu tunggu *Server Processing* bisa membengkak hingga >1.5 detik per request. Jeda `100ms` memberikan buffer yang aman agar koneksi TCP socket browser tidak *stall* atau *timeout*.

---

## 4. Pedoman Bagi Pengembang (Developer Guidelines)

1. **JANGAN menaikkan `step` di atas 500 (e-Invoice) atau 1000 (Returnsheets/SPT)** sesuai dengan batas UI resmi portal Coretax terkait.
2. **JANGAN mengurangi `delayMs` di bawah 100ms** karena hambatan utama adalah Network RTT & Server Processing Time Coretax. Kontrol preset kecepatan di popup mengikuti aturan ini: pengali `DELAY_PRESET_MULTIPLIER` tidak boleh ada yang < 1.
3. **JANGAN menghapus `delay(800)`** pada pengunduhan PDF massal untuk menghindari penolakan *bulk request* dari server.
4. **Pertahankan mekanisme *Circuit Breaker*** (`MAX_ERRORS = 3`) agar ekstensi tidak melakukan spamming request saat server DJP sedang mengalami gangguan (*down/maintenance*).
5. **Selalu hormati respon error HTTP 429 / 504** dengan memberikan jeda pemulihan (*backoff*) yang cukup.

