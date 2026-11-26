import { useEffect, useState } from 'react';
import { Session } from './components/Session';
import { Icon } from './components/Icon';
import { getFile, putFile, ConflictError, type GhConfig } from './lib/github';
import {
  parseSyncFile,
  nextVersion,
  shuffled,
  buildDayPlans,
  cardsForDay,
  isLockActive,
  mergeCompletedDays,
  newSessionLock,
  localDayKey,
  UPDATED_BY_PHONE,
  type SessionLock,
  type SessionResult,
  type SyncCard,
  type SyncFile,
} from './lib/sync';
import {
  loadConfig,
  saveConfig,
  clearConfig,
  loadSnapshot,
  saveSnapshot,
  savePending,
  loadPending,
  clearPending,
  getClientId,
  loadCompletedDays,
  saveCompletedDays,
  rememberCompletedDays,
} from './lib/storage';

type Screen = 'home' | 'session' | 'done';

const DEFAULT_OWNER = 'HoanDC-Git';
const DEFAULT_REPO = 'LearnChineseSync';
const DEFAULT_PATH = 'sync.json';

function deviceLabel(device: string | null | undefined): string {
  return device === 'laptop' ? 'Laptop' : 'Điện thoại';
}

function fmtVersion(v: number): string {
  if (!v) return '—';
  return new Date(v * 1000).toLocaleString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Ép màn ngang (best-effort): PWA standalone thì manifest lo, tab thường thì thử API. */
function lockLandscape() {
  try {
    screen.orientation.lock('landscape').catch(() => {});
  } catch {
    /* CSS fallback tự xoay khi viewport dọc */
  }
}

function unlockOrientation() {
  try {
    screen.orientation.unlock();
  } catch {
    /* bỏ qua */
  }
}

export function App() {
  const [cfg, setCfg] = useState<GhConfig | null>(() => loadConfig());
  const [snapshot, setSnapshot] = useState<SyncFile | null>(() => loadSnapshot()?.file ?? null);
  const [screen, setScreen] = useState<Screen>('home');
  const [sessionCards, setSessionCards] = useState<SyncCard[]>([]);
  const [order, setOrder] = useState<number[]>([]);
  const [results, setResults] = useState<SessionResult[]>([]);
  const [pending, setPending] = useState<SessionResult[] | null>(() => loadPending()?.results ?? null);
  const [dayIndex, setDayIndex] = useState(0);
  const [completedDays, setCompletedDays] = useState<string[]>(() => loadCompletedDays());
  const [activeDayKey, setActiveDayKey] = useState<string>(() => localDayKey());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [offlineReady, setOfflineReady] = useState(false);
  const [showCfg, setShowCfg] = useState(false);
  const [pushed, setPushed] = useState(false);
  const [exitPrompt, setExitPrompt] = useState<SessionResult[] | null>(null);
  const [exitSaving, setExitSaving] = useState(false);
  const [exitError, setExitError] = useState<string | null>(null);
  const [cloudInfo, setCloudInfo] = useState<{
    version: number;
    count: number;
    lock: SessionLock | null;
  } | null>(null);
  const [checking, setChecking] = useState(false);

  // Form cấu hình — owner/repo để sẵn, bấm vào sửa khi cần.
  const [fOwner, setFOwner] = useState(cfg?.owner ?? DEFAULT_OWNER);
  const [fRepo, setFRepo] = useState(cfg?.repo ?? DEFAULT_REPO);
  const [fPath, setFPath] = useState(cfg?.path ?? DEFAULT_PATH);
  const [fToken, setFToken] = useState('');

  const dayPlans = snapshot ? buildDayPlans(snapshot.cards, completedDays) : [];
  // Ngày đang chọn có thể bị khóa lại sau khi cập nhật cloud — rơi về hôm nay.
  const selectedLocked = Boolean(dayPlans[dayIndex] && !dayPlans[dayIndex].unlocked);
  const activeDayIndex = dayPlans[dayIndex]?.unlocked ? dayIndex : 0;
  const selectedPlan = dayPlans[activeDayIndex];

  const goHome = () => {
    unlockOrientation();
    setScreen('home');
    setMsg(null);
  };

  const startSession = (file: SyncFile, dayKey: string) => {
    const list = cardsForDay(file.cards, dayKey);
    if (list.length === 0) {
      setMsg({
        kind: 'err',
        text: 'Ngày này không còn từ nào đến hạn. Chọn ngày khác hoặc cập nhật từ cloud.',
      });
      return;
    }
    lockLandscape();
    setSessionCards(list);
    setOrder(shuffled(list.map((_, i) => i)));
    setResults([]);
    setPushed(false);
    setMsg(null);
    setActiveDayKey(dayKey);
    setScreen('session');
  };

  /**
   * Xin khóa phiên trên cloud bằng CAS rồi trả bản sync mới nhất để học.
   * Trả null (kèm thông báo lỗi) nếu thiết bị kia đang giữ khóa.
   */
  const acquireSession = async (): Promise<SyncFile | null> => {
    if (!cfg) return null;
    setBusy(true);
    setMsg(null);
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const remote = await getFile(cfg);
        if (!remote) {
          throw new Error('Cloud chưa có file sync. Mở app laptop và đồng bộ trước.');
        }
        const file = parseSyncFile(remote.text);
        const lock = file.session_lock;
        if (lock && isLockActive(lock) && lock.client_id !== getClientId()) {
          throw new Error(
            `${deviceLabel(lock.device)} đang trong phiên ôn tập. Hãy kết thúc phiên đó trước khi bắt đầu.`,
          );
        }

        const locked: SyncFile = { ...file, session_lock: newSessionLock(getClientId()) };
        try {
          await putFile(cfg, JSON.stringify(locked), remote.sha, 'sync: phone session lock');
          saveSnapshot(locked);
          setSnapshot(locked);
          setCloudInfo({
            version: locked.version,
            count: locked.cards.length,
            lock: locked.session_lock ?? null,
          });
          setCompletedDays(rememberCompletedDays(locked.completed_days));
          return locked;
        } catch (e) {
          if (!(e instanceof ConflictError)) throw e;
          // Thiết bị khác vừa ghi — đọc lại và kiểm tra khóa của họ.
        }
      }
      throw new Error('File sync vừa đổi, chưa lấy được khóa phiên. Hãy thử lại.');
    } catch (e) {
      setMsg({ kind: 'err', text: e instanceof Error ? e.message : 'Không mở được phiên học.' });
      return null;
    } finally {
      setBusy(false);
    }
  };

  /** Trả khóa nếu điện thoại này đang giữ; lỗi mạng thì khóa tự hết hạn. */
  const releaseSessionLock = async () => {
    if (!cfg) return;
    try {
      const remote = await getFile(cfg);
      if (!remote) return;
      const file = parseSyncFile(remote.text);
      const lock = file.session_lock;
      if (!lock || !isLockActive(lock) || lock.client_id !== getClientId()) return;
      const next: SyncFile = { ...file, session_lock: null };
      await putFile(cfg, JSON.stringify(next), remote.sha, 'sync: release phone session');
      saveSnapshot(next);
      setCloudInfo({ version: next.version, count: next.cards.length, lock: null });
    } catch {
      /* khóa sẽ tự hết hạn sau 2 giờ */
    }
  };

  /** Kiểm tra nhẹ cloud mỗi khi về trang chủ: chỉ đọc version + số thẻ để báo bản mới. */
  const checkCloud = async () => {
    if (!cfg) {
      setCloudInfo(null);
      return;
    }
    setChecking(true);
    try {
      const remote = await getFile(cfg);
      if (remote) {
        const f = parseSyncFile(remote.text);
        setCloudInfo({
          version: f.version,
          count: f.cards.length,
          lock: f.session_lock ?? null,
        });
        setCompletedDays(rememberCompletedDays(f.completed_days));
      } else {
        setCloudInfo(null);
      }
    } catch {
      /* im lặng — nút Cập nhật thủ công sẽ báo lỗi cụ thể */
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    if (screen === 'home') checkCloud();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen, cfg]);

  /** Kéo bản mới nhất từ cloud về máy (dùng cho nút Cập nhật và bản offline). */
  const pullLatest = async (): Promise<SyncFile | null> => {
    if (!cfg) {
      setMsg({ kind: 'err', text: 'Chưa cấu hình repo — mở Cấu hình bên dưới.' });
      setShowCfg(true);
      return null;
    }
    setBusy(true);
    setMsg(null);
    setOfflineReady(false);
    try {
      const remote = await getFile(cfg);
      if (!remote) {
        setMsg({ kind: 'err', text: 'Cloud chưa có file sync. Mở app laptop và ấn Đồng bộ ngay trước.' });
        return null;
      }
      const file = parseSyncFile(remote.text);
      saveSnapshot(file);
      setSnapshot(file);
      setCloudInfo({
        version: file.version,
        count: file.cards.length,
        lock: file.session_lock ?? null,
      });
      setCompletedDays(rememberCompletedDays(file.completed_days));
      return file;
    } catch (e) {
      const cached = loadSnapshot();
      setMsg({ kind: 'err', text: e instanceof Error ? e.message : 'Tải thất bại.' });
      if (cached && cached.file.cards.length > 0) setOfflineReady(true);
      return null;
    } finally {
      setBusy(false);
    }
  };

  /** Nút Học bài: kiểm tra pending/khóa ngày, xin khóa cloud rồi vào phiên. */
  const pullAndStart = async () => {
    if (!selectedPlan) return;
    if (!cfg) {
      setMsg({ kind: 'err', text: 'Chưa cấu hình repo — mở Cấu hình bên dưới.' });
      setShowCfg(true);
      return;
    }
    if (pending && pending.length > 0) {
      setMsg({
        kind: 'err',
        text: 'Còn kết quả chưa lưu lên cloud. Bấm “Đồng bộ ngay” trước khi bắt đầu ngày mới để tránh ghi đè dữ liệu cũ.',
      });
      return;
    }
    if (!selectedPlan.unlocked) {
      setMsg({ kind: 'err', text: 'Ngày này chưa mở khóa. Hoàn thành ngày trước đó trước nhé.' });
      return;
    }
    if (selectedPlan.count === 0) {
      setMsg({ kind: 'err', text: 'Ngày này không còn từ nào đến hạn.' });
      return;
    }

    lockLandscape();
    const file = await acquireSession();
    if (!file) {
      unlockOrientation();
      return;
    }

    // Cloud có thể vừa đổi ngày/khóa; kiểm tra lại trên bản vừa lấy.
    const freshDays = rememberCompletedDays(file.completed_days);
    setCompletedDays(freshDays);
    const plan = buildDayPlans(file.cards, freshDays)[selectedPlan.offset] ?? buildDayPlans(file.cards, freshDays)[0];
    if (!plan.unlocked) {
      unlockOrientation();
      setMsg({ kind: 'err', text: 'Ngày này vừa bị khóa lại vì dữ liệu cloud đã đổi. Hãy thử lại.' });
      void releaseSessionLock();
      return;
    }
    if (plan.count === 0) {
      unlockOrientation();
      setMsg({ kind: 'err', text: 'Ngày này không còn từ nào đến hạn.' });
      void releaseSessionLock();
      return;
    }
    startSession(file, plan.key);
  };

  /** Nút Cập nhật: chỉ refresh danh sách, không vào phiên học. */
  const refreshOnly = async () => {
    const file = await pullLatest();
    if (file) {
      setMsg({ kind: 'ok', text: `Đã cập nhật: ${file.cards.length} thẻ (bản ${fmtVersion(file.version)}).` });
    }
  };

  const startOffline = () => {
    const cached = loadSnapshot();
    if (!cached) return;

    const lock = cached.file.session_lock;
    if (lock && isLockActive(lock) && lock.client_id !== getClientId()) {
      setMsg({
        kind: 'err',
        text: `${deviceLabel(lock.device)} đang trong phiên ôn tập. Hãy kết thúc phiên đó trước khi bắt đầu.`,
      });
      return;
    }
    if (
      !window.confirm(
        'Không có mạng nên chưa khóa được phiên học trên cloud. Laptop vẫn có thể mở phiên cùng lúc. Vẫn học offline?',
      )
    ) {
      return;
    }

    setSnapshot(cached.file);
    const plan = buildDayPlans(cached.file.cards, loadCompletedDays())[selectedPlan?.offset ?? 0];
    if (!plan || !plan.unlocked) {
      setMsg({ kind: 'err', text: 'Ngày này chưa mở khóa. Hoàn thành ngày trước đó trước nhé.' });
      return;
    }
    startSession(cached.file, plan.key);
  };

  /**
   * Đẩy kết quả lên cloud: merge vào bản cloud MỚI NHẤT (lấy sha tươi) rồi PUT.
   * Gặp Conflict thì tải-merge-đẩy lại đúng 1 lần. Xong thì xóa pending.
   * `releaseLock`: phiên đã kết thúc nên trả khóa của máy này.
   * `completedDay`: ngày vừa học xong, hợp vào `completed_days`.
   */
  const pushResults = async (
    res: SessionResult[],
    opts: { releaseLock?: boolean; completedDay?: string } = {},
  ): Promise<boolean> => {
    if (!cfg) {
      setMsg({ kind: 'err', text: 'Chưa cấu hình repo — mở Cấu hình bên dưới.' });
      return false;
    }
    if (res.length === 0) {
      setMsg({ kind: 'err', text: 'Chưa có kết quả nào để lưu.' });
      return false;
    }
    setBusy(true);
    setMsg(null);
    try {
      const resMap = new Map(res.map((r) => [r.id, r]));
      const mergeCards = (cards: SyncCard[]) =>
        cards.map((c) => {
          const r = resMap.get(c.id);
          if (r) {
            return { ...c, level: r.new_level, next_review: r.next_review, remembered: r.remembered };
          }
          // Giữ cờ `remembered` của các kết quả trước đó còn trên cloud.
          // Nếu xóa về null, laptop sẽ bỏ qua các thẻ đã ôn ở phiên trước
          // khi điện thoại push phiên thứ hai trong cùng ngày.
          return c;
        });

      const buildFile = (base: SyncFile, version: number): SyncFile => {
        const completed = mergeCompletedDays(
          base.completed_days,
          loadCompletedDays(),
          opts.completedDay ? [opts.completedDay] : null,
        );
        const ownLock = base.session_lock?.client_id === getClientId();
        return {
          ...base,
          version,
          updated_by: UPDATED_BY_PHONE,
          updated_at: new Date().toISOString(),
          cards: mergeCards(base.cards),
          completed_days: completed,
          session_lock: opts.releaseLock && ownLock ? null : base.session_lock ?? null,
        };
      };

      const remote = await getFile(cfg);
      const base: SyncFile | null = remote ? parseSyncFile(remote.text) : loadSnapshot()?.file ?? null;
      if (!base) throw new Error('Không có bản nào để lưu lên. Hãy Học bài trước.');

      const file1 = buildFile(base, nextVersion(Math.floor(Date.now() / 1000), base.version));
      try {
        await putFile(
          cfg,
          JSON.stringify(file1),
          remote?.sha ?? null,
          `sync: phone results v${file1.version}`,
        );
        finishPush(file1);
      } catch (e) {
        if (!(e instanceof ConflictError)) throw e;
        const fresh = await getFile(cfg);
        if (!fresh) throw new Error('File cloud biến mất, hãy thử lại.');
        const freshFile = parseSyncFile(fresh.text);
        const file2 = buildFile(
          freshFile,
          nextVersion(Math.floor(Date.now() / 1000), freshFile.version),
        );
        await putFile(cfg, JSON.stringify(file2), fresh.sha, `sync: phone results v${file2.version} (retry)`);
        finishPush(file2);
      }
      return true;
    } catch (e) {
      setMsg({ kind: 'err', text: e instanceof Error ? e.message : 'Lưu thất bại.' });
      if (opts.releaseLock) void releaseSessionLock();
      return false;
    } finally {
      setBusy(false);
    }
  };

  const finishPush = (saved: SyncFile) => {
    saveSnapshot(saved);
    setSnapshot(saved);
    setCompletedDays(rememberCompletedDays(saved.completed_days));
    clearPending();
    setPending(null);
    setPushed(true);
    setMsg({
      kind: 'ok',
      text: `Đã lưu lên cloud (bản ${fmtVersion(saved.version)}). Mở app laptop để kéo về.`,
    });
  };

  const saveCfgForm = () => {
    if (!fOwner.trim() || !fRepo.trim()) {
      setMsg({ kind: 'err', text: 'Owner và repo không được trống.' });
      return;
    }
    // Token để trống = giữ token đã lưu (chỉ lần đầu bắt buộc nhập).
    const token = fToken.trim() || cfg?.token || '';
    if (!token) {
      setMsg({ kind: 'err', text: 'Lần đầu phải nhập token.' });
      return;
    }
    const c: GhConfig = { owner: fOwner.trim(), repo: fRepo.trim(), path: fPath.trim() || DEFAULT_PATH, token };
    const targetChanged =
      !cfg ||
      cfg.owner !== c.owner ||
      cfg.repo !== c.repo ||
      (cfg.path || DEFAULT_PATH) !== c.path;
    if (targetChanged) {
      // Đổi repo/file thì dấu ngày hoàn thành của file cũ không còn nghĩa.
      setCompletedDays(saveCompletedDays([]));
    }
    saveConfig(c);
    setCfg(c);
    setFToken('');
    setMsg({ kind: 'ok', text: 'Đã lưu cấu hình trên máy này.' });
  };

  // Thoát giữa phiên: chưa ôn thẻ nào thì về thẳng, còn không hiện dialog.
  const requestExit = (r: SessionResult[]) => {
    if (r.length === 0) {
      void releaseSessionLock();
      goHome();
      return;
    }
    setExitError(null);
    setExitPrompt(r);
  };

  // ---------------- Màn học ----------------
  if (screen === 'session') {
    return (
      <div className="app">
        <Session
          cards={sessionCards}
          order={order}
          onRequestExit={requestExit}
          onFinish={(r) => {
            setResults(r);
            savePending(r);
            setPending(r);
            setPushed(false);
            setCompletedDays(rememberCompletedDays([activeDayKey]));
            setScreen('done');
            setMsg(null);
            // Tự đẩy 1 lần ngay khi xong 1 lượt, kèm dấu ngày vừa hoàn thành
            // và trả khóa. Lỗi thì pending vẫn giữ + nút thủ công bên dưới.
            void pushResults(r, { releaseLock: true, completedDay: activeDayKey });
          }}
          onSavePartial={(r) => pushResults(r)}
        />
        {exitPrompt && (
          <div className="overlay" onClick={() => setExitPrompt(null)}>
            <div className="sheet" onClick={(e) => e.stopPropagation()}>
              <b>Thoát phiên học?</b>
              <p className="tiny">
                Đã ôn {exitPrompt.length}/{sessionCards.length} thẻ.
              </p>
              {exitError && <div className="msg err">{exitError}</div>}
              <button
                className="btn btn-primary"
                disabled={exitSaving}
                onClick={async () => {
                  setExitSaving(true);
                  setExitError(null);
                  const ok = await pushResults(exitPrompt, { releaseLock: true });
                  setExitSaving(false);
                  if (ok) {
                    setExitPrompt(null);
                    goHome();
                  } else {
                    setExitError('Lưu lỗi — kiểm tra mạng rồi thử lại, hoặc Thoát không lưu.');
                  }
                }}
              >
                {exitSaving ? 'Đang lưu…' : 'Lưu & thoát'}
              </button>
              <button
                className="btn btn-ghost"
                disabled={exitSaving}
                onClick={() => {
                  savePending(exitPrompt);
                  setPending(exitPrompt);
                  setExitPrompt(null);
                  void releaseSessionLock();
                  goHome();
                }}
              >
                Thoát không lưu
              </button>
              <button className="linklike" onClick={() => setExitPrompt(null)}>
                Ở lại học tiếp
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ---------------- Màn xong ----------------
  if (screen === 'done') {
    const remembered = results.filter((r) => r.remembered).length;
    return (
      <div className="app">
        <div className="topbar">
          <span className="title">Kết quả</span>
        </div>
        <div className="center">
          <div className="hero" style={{ color: 'var(--emerald-fg)' }}>
            <Icon name="check" size={56} label="Hoàn thành" />
          </div>
          <div className="stats col">
            <div className="stat">
              <b style={{ color: 'var(--emerald-fg)' }}>{remembered}</b>
              <span>Nhớ</span>
            </div>
            <div className="stat">
              <b style={{ color: 'var(--rose-fg)' }}>{results.length - remembered}</b>
              <span>Quên</span>
            </div>
          </div>
          {msg && <div className={`msg ${msg.kind}`}>{msg.text}</div>}
          <div className="col">
            {!pushed && (
              <button
                className="btn btn-primary"
                disabled={busy}
                onClick={() => pushResults(results, { releaseLock: true, completedDay: activeDayKey })}
              >
                {busy ? 'Đang lưu…' : 'Lưu lại lên cloud'}
              </button>
            )}
            <button className="btn btn-ghost" onClick={goHome}>
              Về trang chủ
            </button>
          </div>
          {!pushed && (
            <p className="tiny">Web đã tự lưu 1 lần khi bạn học xong — nút này để lưu lại nếu lúc đó lỗi mạng.</p>
          )}
        </div>
      </div>
    );
  }

  // ---------------- Trang chủ ----------------
  return (
    <div className="app">
      <div className="topbar">
        <span className="title" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <Icon name="menuBook" size={18} /> Ôn từ tiếng Trung
        </span>
      </div>
      <div className="center">
        <div className="hero">学</div>
        <div className="sub">
          {snapshot ? (
            <>
              Bản đã lưu: <b>{snapshot.cards.length} thẻ</b> · bản {fmtVersion(snapshot.version)}
            </>
          ) : (
            'Chưa có bản lưu nào trên máy này.'
          )}
        </div>
        <div className="sub">
          {checking
            ? 'Đang kiểm tra cloud…'
            : cloudInfo
              ? <>☁ Cloud: <b>{cloudInfo.count} thẻ</b> · bản {fmtVersion(cloudInfo.version)}</>
              : cfg ? 'Chưa kiểm tra được cloud — bấm Cập nhật.' : null}
        </div>

        {cloudInfo && (!snapshot || cloudInfo.version > snapshot.version) && (
          <div className="msg col">
            Cloud có bản mới hơn bản trên máy ({cloudInfo.count} thẻ). Cập nhật rồi hãy học.
            <button
              className="btn btn-primary"
              style={{ minHeight: 48, marginTop: 8 }}
              disabled={busy}
              onClick={refreshOnly}
            >
              {busy ? 'Đang tải…' : 'Cập nhật ngay'}
            </button>
          </div>
        )}

        {cloudInfo?.lock &&
          isLockActive(cloudInfo.lock) &&
          cloudInfo.lock.client_id !== getClientId() && (
            <div className="msg col">
              <b>{deviceLabel(cloudInfo.lock.device)} đang trong phiên ôn tập.</b> Hãy kết thúc phiên
              đó trước khi bắt đầu.
            </div>
          )}

        {pending && pending.length > 0 && (
          <div className="msg err col">
            Còn <b>{pending.length} kết quả chưa lưu</b> lên cloud.
            <button
              className="btn btn-primary"
              style={{ minHeight: 48, marginTop: 8 }}
              disabled={busy || !cfg}
              onClick={() => pushResults(pending, { releaseLock: true })}
            >
              {busy ? 'Đang lưu…' : 'Đồng bộ ngay'}
            </button>
          </div>
        )}

        {msg && <div className={`msg ${msg.kind} col`}>{msg.text}</div>}

        <div className="col">
          {snapshot && snapshot.cards.length > 0 && (
            <div className="scope" role="group" aria-label="Chọn ngày ôn">
              {dayPlans.map((plan) => (
                <button
                  key={plan.key}
                  className={
                    (activeDayIndex === plan.offset ? 'on' : '') + (plan.unlocked ? '' : ' locked')
                  }
                  disabled={!plan.unlocked}
                  onClick={() => setDayIndex(plan.offset)}
                  title={
                    plan.unlocked
                      ? `${plan.label}: ${plan.count} thẻ`
                      : 'Hoàn thành ngày trước để mở khóa'
                  }
                >
                  {!plan.unlocked && <Icon name="lock" size={14} />}
                  {plan.label} ({plan.count})
                </button>
              ))}
            </div>
          )}
          {selectedLocked && (
            <p className="tiny">Hoàn thành ngày trước đó để mở khóa ngày này.</p>
          )}
          <div className="row2">
            <button
              className="btn btn-primary grow"
              disabled={busy || !selectedPlan?.unlocked || selectedPlan.count === 0}
              onClick={pullAndStart}
            >
              {busy ? 'Đang tải…' : 'Học bài'}
            </button>
            <button
              className="btn"
              style={{ minWidth: 56 }}
              disabled={busy || !cfg}
              onClick={refreshOnly}
              title="Cập nhật danh sách từ cloud (không vào phiên học)"
              aria-label="Cập nhật danh sách"
            >
              <Icon name="sync" size={20} />
            </button>
          </div>
          {offlineReady && (
            <button className="btn btn-ghost" onClick={startOffline}>
              Học với bản đã lưu (không mạng)
            </button>
          )}
          <button className="linklike" onClick={() => setShowCfg((v) => !v)}>
            {showCfg ? 'Ẩn cấu hình ▲' : 'Cấu hình repo & token ▼'}
          </button>
        </div>

        {showCfg && (
          <div className="config">
            <div className="row">
              <label>
                Owner (bấm để sửa)
                <input value={fOwner} onChange={(e) => setFOwner(e.target.value)} autoComplete="off" />
              </label>
              <label>
                Repo sync private (bấm để sửa)
                <input value={fRepo} onChange={(e) => setFRepo(e.target.value)} autoComplete="off" />
              </label>
            </div>
            <label>
              Đường dẫn file
              <input value={fPath} onChange={(e) => setFPath(e.target.value)} autoComplete="off" />
            </label>
            <label>
              Token (PAT quyền Contents)
              <input
                type="password"
                value={fToken}
                onChange={(e) => setFToken(e.target.value)}
                placeholder="github_pat_... (để trống nếu giữ nguyên)"
                autoComplete="off"
              />
            </label>
            <button className="btn btn-primary" style={{ minHeight: 48 }} onClick={saveCfgForm}>
              Lưu cấu hình
            </button>
            {cfg && (
              <button
                className="linklike"
                onClick={() => {
                  clearConfig();
                  setCfg(null);
                  setMsg({ kind: 'ok', text: 'Đã xóa cấu hình khỏi máy này.' });
                }}
              >
                Xóa cấu hình khỏi máy
              </button>
            )}
            <p className="tiny">
              Token chỉ nằm trong máy này, không gửi đi đâu ngoài api.github.com. Repo code web là public nhưng không chứa token.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
