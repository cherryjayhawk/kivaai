# Verifikasi checkout dan QRIS dinamis — 16 September 2026

> Catatan runtime: laporan tes backend di bawah dibuat pada implementasi Hono lama. Hono tetap di repo sebagai referensi; aplikasi sekarang memakai Go di `apps/api-go`. Hasil Hono tidak membuktikan perilaku Go, jadi gunakan bagian batas verifikasi sebagai pengingat bahwa alur Go masih perlu validasi tersendiri.

## Hasil

Alur yang diverifikasi: mutasi keranjang → checkout HTTP/tool AI → charge QRIS → polling/webhook → status order, reservasi stok, dan log pembayaran.

- 21 tes backend menjalankan fungsi SQL produksi di PostgreSQL dalam memori (PGlite), termasuk aktivasi pembayaran langganan SaaS.
- 4 tes widget memeriksa polling dan deadline.
- Type-check dan build API, widget, serta docs berhasil.
- Browser: settlement, gangguan jaringan, settlement setelah timer habis, dan expiry terkonfirmasi berhasil ditampilkan oleh komponen widget asli.
- Migrasi 00004–00006 berhasil diterapkan ke Supabase development terhubung setelah persetujuan pengguna. Riwayat migrasi lokal dan remote cocok hingga 00006.
- Pemeriksaan read-only memastikan kolom pembayaran dan keenam RPC tersedia pada Supabase terhubung. Tidak ada charge ke merchant atau transaksi uang selama verifikasi.

## Perbaikan utama

- Menghapus token Snap palsu dari tool checkout; tool dan HTTP menggunakan layanan QRIS yang sama.
- Harga dari katalog, validasi jumlah, stok dicadangkan secara atomik, cart snapshot terkunci saat pending.
- Retry menggunakan order ID yang sama. Respons charge hilang dipulihkan melalui GET Status.
- QR berasal dari action Midtrans; mengutamakan generate-qr-code-v2 berformat ASPI.
- Status/nominal/transaction ID/mata uang diverifikasi. Webhook memverifikasi signature serta GET Status.
- Fulfillment dan pelepasan reservasi idempoten. Notifikasi terlambat tidak mengubah paid/shipped kembali menjadi pending.
- Endpoint polling sesuai widget, pembatasan 3 detik pada database, tidak ada request bertumpuk.
- Ownership tenant dan sesi pembeli berlaku pada status QR, generate, dan pelacakan order.
- Keranjang widget kini memiliki endpoint quantity yang benar dan menampilkan error server.
- Link unduhan digital dibuat ulang saat pembeli pemilik order melacak order berstatus paid/shipped/delivered.
- Snap token hanya membuat subscription pending. Aktivasi paket dan log pembayaran SaaS menunggu GET Status terverifikasi dan disimpan atomik; duplikasi serta pembayaran lama yang terlambat tidak mengganti paket yang lebih baru.

## Batas verifikasi

Respons Midtrans disimulasikan dengan kontrak HTTP resmi, bukan respons dari merchant Sandbox. Gambar pada preview sengaja bukan QR yang bisa dibayar. Tes router menyuntikkan tenant/session terautentikasi; autentikasi JWT, percakapan LLM penuh, dan webhook publik belum diuji end-to-end. PGlite menjalankan SQL transaksi tetapi bukan uji beban PostgreSQL multi-instance.

Supabase terhubung telah menerima migrasi 00004–00006. Pemeriksaan kolom products, carts, orders, subscriptions serta schema RPC prepare_qris_checkout, apply_qris_status, claim_qris_poll, release_uncreated_qris, mutate_widget_cart, dan apply_saas_payment berhasil. Pemeriksaan remote ini memastikan ketersediaan schema; skenario transaksi tetap diverifikasi melalui tes lokal PGlite, belum melalui transaksi end-to-end pada Supabase terhubung.

Koreksi pemeriksaan environment pada 16 September: awalan key tidak menentukan kompatibilitas environment. Key di apps/api/.env diterima endpoint GET Status Midtrans Sandbox: permintaan order ID acak mengembalikan status Midtrans 404 (Transaction doesn't exist), bukan 401 autentikasi. Validasi awalan SB- yang terlalu ketat telah dihapus. Mode aplikasi tetap sandbox. Pemeriksaan ini tidak membuat charge dan belum membuktikan aktivasi kanal QRIS atau alur pembayaran merchant end-to-end. Tidak ada key yang ditampilkan.

Migrasi yang sudah diterapkan:
- packages/db/supabase/migrations/00004_qris_payment_integrity.sql
- packages/db/supabase/migrations/00005_widget_cart_integrity.sql
- packages/db/supabase/migrations/00006_subscription_payment_integrity.sql

Migrasi menambah kolom/fungsi, mengisi ownership/expiry order lama dari cart, menandai order historis yang sudah paid sebagai fulfilled, serta mengunci perubahan cart pending. Tidak menghapus tabel/data. Status historis yang sebelumnya salah tidak dapat dibuktikan tanpa rekonsiliasi merchant.

Catatan historis: scripts/reconcile-payments.ts berada di backend Hono lama dan tidak boleh dijadwalkan sebagai prosedur untuk runtime Go. Backend Go merekonsiliasi status saat polling widget dan webhook diterima; scheduler rekonsiliasi massal belum tersedia. Jika GET Status gagal, reservasi tetap ditahan; jika merchant menyatakan 404 setelah deadline ditambah satu menit dan belum ada transaction ID, reservasi dapat dilepas.

Konfigurasi saat ini satu merchant Midtrans pada environment server untuk seluruh tenant; kredensial merchant per tenant belum tersedia.

Billing SaaS memakai Snap terpisah. Pembuatan token, pending sebelum pembayaran, aktivasi terverifikasi, webhook duplikat, fraud/nominal salah, dan pembayaran lama yang terlambat sudah diuji lokal. Subscription historis tanpa expected_amount tidak diaktifkan otomatis dan memerlukan rekonsiliasi merchant. Renewal otomatis, refund/dispute SaaS, dan pemulihan token Snap saat jaringan terputus belum diuji end-to-end; ini bukan sertifikasi kesiapan seluruh billing produksi.

## Menjalankan ulang

```powershell
cd apps/api-go
go test ./...
cd ../..
bun run --cwd ./apps/widget test
```

Preview komponen: jalankan Vite widget dan buka /tests/qris-preview.html. Ini development-only dan tidak masuk output build widget.

## Referensi resmi

- https://docs.midtrans.com/reference/qris
- https://docs.midtrans.com/reference/custom-expiry-object
- https://docs.midtrans.com/reference/get-transaction-status
- https://docs.midtrans.com/docs/https-notification-webhooks
- https://docs.midtrans.com/docs/testing-payment-on-sandbox
- https://www.bi.go.id/id/fungsi-utama/sistem-pembayaran/ritel/kanal-layanan/QRIS/default.aspx
