import { ApiError, post } from './net';
import type { Me } from '../../shared/types';

const SIDE = 400;

/** 중앙 정사각형 자르기 및 축소. 원본 메타데이터 제외. */
export async function shrink(file: Blob): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const s = Math.min(img.naturalWidth, img.naturalHeight);
    const c = document.createElement('canvas');
    c.width = c.height = SIDE;
    const x = c.getContext('2d')!;
    x.imageSmoothingQuality = 'high';
    x.fillStyle = '#fff';
    x.fillRect(0, 0, SIDE, SIDE);
    x.drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) / 2, s, s, 0, 0, SIDE, SIDE);
    return await new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new ApiError('photo'))), 'image/jpeg', 0.84));
  } catch {
    throw new ApiError('photo');
  } finally {
    URL.revokeObjectURL(url);
  }
}

export const upload = (photo: Blob, token: string) => post<Me>('/api/photo', { authorization: `Bearer ${token}`, 'content-type': photo.type }, photo, 40);
