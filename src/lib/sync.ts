// Logic sync + SRS — port 1-1 từ src-tauri/src/domain/{sync,srs}.rs của app laptop.
// Mọi thay đổi bảng SRS ở đây PHẢI đổi đồng thời phía Rust.

export const MAX_LEVEL = 8;
export const UPDATED_BY_PHONE = 'phone';
export const UPDATED_BY_LAPTOP = 'laptop';

export interface SyncCard {
  id: number;
  hanzi: string;
  pinyin: string | null;
  meaning: string | null;
  level: number;
  next_review: string | null;
  remembered?: boolean | null;
}

export interface SessionLock {
  client_id: string;
  device: string;
  acquired_at: string;
  expires_at: string;
}

export interface SyncFile {
  version: number;
  updated_by: string;
  updated_at: string;
  cards: SyncCard[];
  /** Các ngày local (YYYY-MM-DD) đã hoàn thành; file cũ không có trường này. */
  completed_days?: string[];
  /** Khóa phiên học chung với laptop; hết hạn thì coi như đang rảnh. */
  session_lock?: SessionLock | null;
}

export interface SrsResult {
  new_level: number;
  next_review: string;
  days_interval: number;
}

/** Kết quả 1 thẻ sau phiên ôn (dùng chung Session/App/storage). */
export interface SessionResult {
  id: number;
  remembered: boolean;
  new_level: number;
  next_review: string;
}

/** Khóa phiên có hiệu lực 2 giờ, khớp SESSION_LEASE_MINUTES bên Rust. */
export const SESSION_LEASE_MINUTES = 120;

/** Ngày local dạng YYYY-MM-DD (không dùng toISOString vì nó là UTC). */
export function localDayKey(d: Date = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Ngày local cách hôm nay `offset` ngày (0 = hôm nay). */
export function dayOffsetKey(offset: number, from: Date = new Date()): string {
  const d = new Date(from);
  d.setDate(d.getDate() + offset);
  return localDayKey(d);
}

/**
 * Thẻ thuộc ngày `dayKey`: thẻ mới và thẻ quá hạn dồn vào hôm nay, còn lại
 * đúng ngày local của `next_review`.
 */
export function isCardInDay(c: SyncCard, dayKey: string, now: Date = new Date()): boolean {
  const today = localDayKey(now);
  if (!c.next_review) return dayKey === today;
  const t = new Date(c.next_review).getTime();
  if (Number.isNaN(t)) return false;
  const dueKey = localDayKey(new Date(t));
  if (dueKey <= today) return dayKey === today;
  return dueKey === dayKey;
}

export function cardsForDay(cards: SyncCard[], dayKey: string, now: Date = new Date()): SyncCard[] {
  return cards.filter((c) => isCardInDay(c, dayKey, now));
}

export interface DayPlan {
  key: string;
  offset: number;
  label: string;
  count: number;
  unlocked: boolean;
}

/**
 * Ba ngày học: hôm nay luôn mở; ngày mai mở khi hôm nay xong; ngày kia mở
 * khi cả hôm nay và ngày mai xong. Ngày không còn thẻ nào coi như đã xong.
 */
export function buildDayPlans(
  cards: SyncCard[],
  completedDays: string[],
  now: Date = new Date(),
): DayPlan[] {
  const labels = ['Hôm nay', 'Ngày mai', 'Ngày kia'];
  const keys = [0, 1, 2].map((offset) => dayOffsetKey(offset, now));
  const counts = keys.map((key) => cardsForDay(cards, key, now).length);
  const done = new Set(completedDays);

  const complete = (i: number) => counts[i] === 0 || done.has(keys[i]);

  return keys.map((key, i) => ({
    key,
    offset: i,
    label: labels[i],
    count: counts[i],
    unlocked: i === 0 || (i === 1 ? complete(0) : complete(0) && complete(1)),
  }));
}

/** Hợp nhiều nguồn ngày hoàn thành, bỏ giá trị lạ và sắp xếp. */
export function mergeCompletedDays(
  ...lists: Array<string[] | undefined | null>
): string[] {
  const set = new Set<string>();
  for (const list of lists) {
    for (const day of list ?? []) {
      if (typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day)) set.add(day);
    }
  }
  return [...set].sort();
}

export function isLockActive(
  lock: SessionLock | null | undefined,
  now: number = Date.now(),
): boolean {
  if (!lock) return false;
  const expires = new Date(lock.expires_at).getTime();
  return !Number.isNaN(expires) && expires > now;
}

/** Khóa mới cho phiên bắt đầu bây giờ, do điện thoại giữ. */
export function newSessionLock(clientId: string): SessionLock {
  const now = Date.now();
  return {
    client_id: clientId,
    device: UPDATED_BY_PHONE,
    acquired_at: new Date(now).toISOString(),
    expires_at: new Date(now + SESSION_LEASE_MINUTES * 60_000).toISOString(),
  };
}

function daysInterval(level: number): number {
  switch (level) {
    case 0: return 0;
    case 1:
    case 2: return 1;
    case 3: return 3;
    case 4: return 7;
    case 5: return 14;
    case 6: return 30;
    case 7: return 60;
    default: return 120;
  }
}

/** Port của srs::calculate_next_review: level 0 -> ngay bây giờ, còn lại -> 0h local + N ngày. */
export function calculateNextReview(currentLevel: number, remembered: boolean): SrsResult {
  const new_level = remembered
    ? Math.min(currentLevel + 1, MAX_LEVEL)
    : Math.max(currentLevel - 1, 0);
  const days_interval = daysInterval(new_level);
  let next_review: string;
  if (new_level === 0) {
    next_review = new Date().toISOString();
  } else {
    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0); // 0h giờ local (khớp phía Rust)
    next_review = new Date(midnight.getTime() + days_interval * 86400_000).toISOString();
  }
  return { new_level, next_review, days_interval };
}

/** Version push mới = max(giờ hiện tại, remote+1) — tăng đơn điệu dù lệch đồng hồ. */
export function nextVersion(nowSec: number, remoteVersion: number): number {
  return Math.max(nowSec, remoteVersion + 1);
}

export function parseSyncFile(text: string): SyncFile {
  const f = JSON.parse(text) as SyncFile;
  if (typeof f.version !== 'number' || f.version <= 0) throw new Error('File sync thiếu version hợp lệ.');
  if (f.updated_by !== UPDATED_BY_PHONE && f.updated_by !== UPDATED_BY_LAPTOP) {
    throw new Error(`File sync có updated_by lạ: ${f.updated_by}`);
  }
  if (!Array.isArray(f.cards)) throw new Error('File sync thiếu danh sách cards.');

  // File cũ không có 2 trường này; chuẩn hóa để phần còn lại khỏi phải kiểm tra.
  const completed_days = mergeCompletedDays(f.completed_days);
  const rawLock = f.session_lock;
  const session_lock =
    rawLock &&
    typeof rawLock === 'object' &&
    typeof rawLock.client_id === 'string' &&
    typeof rawLock.device === 'string' &&
    typeof rawLock.expires_at === 'string'
      ? {
          client_id: rawLock.client_id,
          device: rawLock.device,
          acquired_at: typeof rawLock.acquired_at === 'string' ? rawLock.acquired_at : '',
          expires_at: rawLock.expires_at,
        }
      : null;

  return { ...f, completed_days, session_lock };
}

/** Nhãn độ thuộc theo level SRS — copy từ app laptop (getMasteryLabel). */
export function getMasteryLabel(level: number): string {
  const labels: Record<number, string> = {
    0: 'Làm quen',
    1: 'Sơ cấp',
    2: 'Cơ bản',
    3: 'Trung cấp',
    4: 'Tiến bộ',
    5: 'Cao cấp',
    6: 'Thành thạo',
    7: 'Điêu luyện',
    8: 'Tinh thông',
  };
  return labels[level] ?? `Lvl ${level}`;
}

/** Xáo trộn thứ tự học (Fisher–Yates), không đột biến mảng gốc. */
export function shuffled<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
