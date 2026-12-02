import { readWidgetStorage, writeWidgetStorage } from '../lib/widget-storage';

export interface BuyerInfo {
  contactId?: string | null;
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  addressLine?: string | null;
  subdistrict?: string | null;
  district?: string | null;
  city?: string | null;
  province?: string | null;
  postalCode?: string | null;
  destinationAreaId?: string | null;
  deliveryNote?: string | null;
}

export interface BuyerInfoSnapshot {
  buyer: BuyerInfo;
  serverSaved: boolean;
  updatedAt: number;
}

export function readBuyerInfo(): BuyerInfo | null {
  const stored = readWidgetStorage<BuyerInfoSnapshot | BuyerInfo>('buyer-info');
  if (!stored) return null;
  return 'buyer' in stored ? stored.buyer : stored;
}

export function readBuyerInfoSnapshot(): BuyerInfoSnapshot | null {
  const stored = readWidgetStorage<BuyerInfoSnapshot>('buyer-info');
  return stored && 'buyer' in stored ? stored : null;
}

export function saveBuyerInfoLocally(buyer: BuyerInfo, serverSaved = false): void {
  writeWidgetStorage('buyer-info', { buyer, serverSaved, updatedAt: Date.now() } satisfies BuyerInfoSnapshot);
}

export function hasCompleteBuyerInfo(buyer?: BuyerInfo | null): boolean {
  return Boolean(
    buyer?.name && buyer.email && buyer.phone && buyer.addressLine &&
    buyer.subdistrict && buyer.district && buyer.city && buyer.province &&
    buyer.postalCode && buyer.destinationAreaId,
  );
}
