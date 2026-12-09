import { useCallback, useEffect, useRef, useState } from "react";
import * as SftpService from "../../bindings/xlink/backend/sftp/service.js";
import ConfirmDialog from "./ConfirmDialog";

type Transfer = { id: number; direction: number; localPath: string; remotePath: string; size: number; transferred: number; state: string; error: string };

const MIN_W = 220;
const MAX_W = 600;
const W_KEY = "xlink.queueWidth";

/** TransferQueue：500ms 轮询 ListTransfers（分块进度不走事件，规则 2）。
 *  左缘拖拽条可调整队列面板宽度（持久化）。 */
export default function TransferQueue() {
  const [list, setList] = useState<Transfer[]>([]);
  const [confirmClear, setConfirmClear] = useState(false);
  const [width, setWidth] = useState(() => {
    const w = Number(localStorage.getItem(W_KEY));
    return w >= MIN_W && w <= MAX_W ? w : 300;
  });
  const dragRef = useRef<{ startX: number; startW: number } | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const followRef = useRef(true);

  const onResizerDown = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      dragRef.current = { startX: e.clientX, startW: width };
      const move = (ev: MouseEvent) => {
        if (!dragRef.current) return;
        const w = Math.min(MAX_W, Math.max(MIN_W, dragRef.current.startW + (dragRef.current.startX - ev.clientX)));
        setWidth(w);
      };
      const up = () => {
        dragRef.current = null;
        window.removeEventListener("mousemove", move);
        window.removeEventListener("mouseup", up);
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
        setWidth((w) => {
          localStorage.setItem(W_KEY, String(w));
          return w;
        });
      };
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
      window.addEventListener("mousemove", move);
      window.addEventListener("mouseup", up);
    },
    [width],
  );

  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const l = ((await SftpService.ListTransfers()) as never[]) || [];
        if (alive) setList(l as Transfer[]);
      } catch {
        /* 忽略 */
      }
    };
    poll();
    const timer = setInterval(poll, 500);
    const onChange = () => poll();
    window.addEventListener("sftp-queue-changed", onChange);
    return () => {
      alive = false;
      clearInterval(timer);
      window.removeEventListener("sftp-queue-changed", onChange);
    };
  }, []);

  // 自动跟随最新任务：列表更新后吸底；用户上滚查看旧任务时暂停，滚回底部恢复。
  useEffect(() => {
    const el = listRef.current;
    if (el && followRef.current) el.scrollTop = el.scrollHeight;
  }, [list]);

  const onListScroll = () => {
    const el = listRef.current;
    if (el) followRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  };

  const act = async (fn: Promise<unknown>) => {
    try {
      await fn;
      setList(((await SftpService.ListTransfers()) as never[]) || []);
    } catch (e) {
      window.alert("操作失败：" + (e instanceof Error ? e.message : String(e)));
    }
  };

  if (list.length === 0) return null;

  return (
    <>
      <div className="queue-resizer" title="拖动调整宽度" onMouseDown={onResizerDown} />
      <div className="transfer-queue" style={{ width, flexShrink: 0 }}>
        <div className="queue-head">
          传输队列
          <button className="queue-clear" onClick={() => setConfirmClear(true)}>
            全部清除
          </button>
        </div>
        {confirmClear && (
          <ConfirmDialog
            title="全部清除"
            message="将取消未完成的任务并清空传输队列记录，确定继续？"
            confirmText="清除"
            onConfirm={async () => {
              await act(SftpService.ClearAll());
              setConfirmClear(false);
            }}
            onCancel={() => setConfirmClear(false)}
          />
        )}
        <ul ref={listRef} onScroll={onListScroll}>
          {list.map((t) => {
            const pct = t.size > 0 ? Math.min(100, Math.round((t.transferred / t.size) * 100)) : 0;
            const arrow = t.direction === 1 ? "↑" : "↓";
            return (
              <li key={String(t.id)}>
                <span className={"dot " + (t.state === "success" ? "connected" : t.state === "running" ? "connecting" : "error")} />
                <span className="t-arrow">{arrow}</span>
                <span className="t-name" title={t.localPath + " → " + t.remotePath}>
                  {(t.direction === 1 ? t.remotePath : t.localPath).split(/[\\/]/).pop()}
                </span>
                <progress value={pct} max={100} />
                <span className="t-pct">{pct}%</span>
                <span className="t-state">{t.state}</span>
                {t.error && <span className="t-err" title={t.error}>!</span>}
                <span className="t-actions">
                  {t.state === "running" && (
                    <button onClick={() => act(SftpService.Pause(t.id))}>暂停</button>
                  )}
                  {(t.state === "paused" || t.state === "canceled" || t.state === "error") && (
                    <button onClick={() => act(SftpService.Resume(t.id))}>继续</button>
                  )}
                  {(t.state === "running" || t.state === "paused") && (
                    <button onClick={() => act(SftpService.Cancel(t.id))}>取消</button>
                  )}
                  {t.state === "success" && (
                    <button onClick={() => act(SftpService.Retry(t.id))}>重传</button>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      </div>
    </>
  );
}