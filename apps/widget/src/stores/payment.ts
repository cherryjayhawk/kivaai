import { createSignal } from 'solid-js';

export type PaymentStatus = 'idle' | 'loading' | 'pending' | 'paid' | 'expired' | 'error';

export interface PaymentData {
  status?: PaymentStatus;
  qrUrl?: string | null;
  orderId?: string | null;
  expiresAt?: string | null;
  amount?: number;
}

const [paymentStatus, setPaymentStatus] = createSignal<PaymentStatus>('idle');
const [qrUrl, setQrUrl] = createSignal<string | null>(null);
const [orderId, setOrderId] = createSignal<string | null>(null);
const [expiresAt, setExpiresAt] = createSignal<string | null>(null);
const [amount, setAmount] = createSignal<number>(0);

const startPayment = (data: PaymentData) => {
  setPaymentStatus(data.status || 'pending');
  setQrUrl(data.qrUrl || null);
  setOrderId(data.orderId || null);
  setExpiresAt(data.expiresAt || null);
  setAmount(data.amount || 0);
};

const resetPayment = () => {
  setPaymentStatus('idle');
  setQrUrl(null);
  setOrderId(null);
  setExpiresAt(null);
  setAmount(0);
};

export {
  paymentStatus, setPaymentStatus,
  qrUrl, setQrUrl,
  orderId, setOrderId,
  expiresAt, setExpiresAt,
  amount, setAmount,
  startPayment, resetPayment
};
