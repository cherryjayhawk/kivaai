# Kesiapan Privasi dan Penanganan Komplain MVP

Dokumen ini mencatat batas fitur yang sudah ada dan langkah operasional yang masih harus diselesaikan. Ini bukan pernyataan kepatuhan hukum.

## Yang sudah tersedia di aplikasi

- Pengaturan merchant menyediakan URL kebijakan privasi dan email/telepon layanan pelanggan. Widget menampilkan tautan dan kontak tersebut pada formulir data pembeli.
- Ekspor data pada halaman detail kontak berisi profil kontak, sesi, seluruh pesan, pesanan, dan tiket bantuan yang terhubung.
- Permintaan handoff dapat dikategorikan sebagai bantuan umum, komplain, retur/refund, masalah pesanan, atau permintaan privasi.
- Tiket menyimpan status, alasan, nomor referensi pesanan, petugas, waktu verifikasi identitas untuk permintaan privasi, dan catatan penyelesaian internal. API juga mencoba menambahkan peristiwa perubahan tiket ke audit organisasi.
- Kasus privasi tidak bisa diselesaikan sebelum petugas mencatat bahwa identitas pemohon sudah diverifikasi.

## Prosedur untuk merchant

1. Terbitkan kebijakan privasi merchant yang menjelaskan data yang dikumpulkan, tujuan penggunaan, penyimpanan, pihak pemroses, kontak hak privasi, serta cara meminta koreksi atau penghapusan. Masukkan URL HTTPS di Pengaturan.
2. Saat menerima permintaan ekspor, koreksi, atau penghapusan, buat/klasifikasikan tiket sebagai **Permintaan privasi**. Verifikasi pemohon melalui email atau nomor yang sudah tercatat, bukan hanya nama atau isi sesi browser.
3. Ekspor data hanya setelah verifikasi. Catat keputusan, ruang lingkup, tanggal, dan tindakan pada catatan penyelesaian tiket.
4. Untuk koreksi kontak, perbarui profil kontak. Jangan mengubah snapshot pesanan historis tanpa proses yang mempertahankan bukti transaksi dan jejak perubahan.
5. Jika permintaan menyentuh pesanan/pembayaran, tahan penghapusan sampai pemilik privasi/operasi menetapkan data mana yang dapat dihapus atau perlu dipertahankan. Jangan menjanjikan penghapusan langsung dari widget.
6. Untuk komplain/retur/refund, catat referensi pesanan dan keputusan. Penyelesaian tiket hanya menutup percakapan CS; fitur ini belum melakukan refund Midtrans, pembatalan kurir, atau retur barang.

## Kesenjangan yang masih terbuka sebelum pilot produksi

- Email/nomor pada formulir checkout belum diverifikasi otomatis. Checkbox pada tiket adalah pernyataan petugas setelah verifikasi manual, bukan bukti verifikasi elektronik.
- Belum ada permintaan hak privasi mandiri yang terverifikasi lewat tautan email, antrean request terpisah, maupun penghapusan/anonymisasi lintas profil, pesan, snapshot pesanan, dan provider.
- Belum ada retensi otomatis untuk percakapan dan data kontak. Data historis masih perlu kebijakan durasi dan proses purge yang mempertahankan bukti transaksi yang diwajibkan.
- Daftar subprosesor, lokasi pemrosesan, perjanjian pemrosesan, peran merchant/Kiva, dan prosedur respons insiden harus dikonfirmasi oleh pemilik bisnis sebelum produksi.
- Antrean komplain belum memiliki SLA, lampiran bukti, penugasan multi-agen, eskalasi keterlambatan, maupun tindakan retur/refund terintegrasi.

Jangan menyebut fitur ini sebagai “kepatuhan privasi penuh” atau “refund selesai” sampai kesenjangan yang relevan ditutup dan proses merchant disetujui.
