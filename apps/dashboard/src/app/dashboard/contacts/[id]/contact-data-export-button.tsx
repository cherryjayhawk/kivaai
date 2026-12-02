"use client";

import { useState } from "react";
import { organizationFetch } from "@/lib/organization-api-client";

export function ContactDataExportButton({ contactId, accessToken }: { contactId: string; accessToken: string }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const exportData = async () => {
    setLoading(true);
    setError("");
    try {
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3002";
      const response = await organizationFetch(
        `${apiUrl}/v1/dashboard/contacts/${encodeURIComponent(contactId)}/export`,
        { headers: { Authorization: `Bearer ${accessToken}` }, cache: "no-store" },
      );
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error || "Data pelanggan belum dapat diekspor.");
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `customer-data-${contactId}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Data pelanggan belum dapat diekspor.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={() => void exportData()}
        disabled={loading}
        className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:text-gray-100 dark:hover:bg-gray-700"
      >
        {loading ? "Menyiapkan ekspor…" : "Ekspor data pelanggan (JSON)"}
      </button>
      <p className="text-xs leading-5 text-gray-500 dark:text-gray-400">
        Ekspor mencakup kontak, riwayat percakapan, pesanan, dan tiket bantuan. Buat tiket Permintaan privasi dan verifikasi identitas pembeli terlebih dahulu.
      </p>
      {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
    </div>
  );
}
