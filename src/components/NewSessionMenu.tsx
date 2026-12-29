import { useEffect, useState } from 'react';
import {
  DndContext,
  closestCenter,
  type Modifier,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  verticalListSortingStrategy,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useSortableSensors } from '../core/sortableSensors';
import { useStore, createSession } from '../store/store';
import { Avatar, Icon, Modal } from './shared';
import { useT } from '../core/i18n';
import { db } from '../db/database';
import type { ChatSession } from '../types/models';

// ============================================================
// 新建对话弹窗（侧边栏「新建」与仪表盘「新建对话」共用）
// ============================================================

/** 拖拽约束：只允许上下拖动，且不超出排序列表（表单）的垂直范围。
 *  替代官方 @dnd-kit/modifiers（未安装），语义等同
 *  restrictToVerticalAxis + restrictToParentElement。 */
const restrictToSortList: Modifier = ({ transform, activeNodeRect, containerNodeRect }) => {
  let { x, y } = transform;
  x = 0;
  if (activeNodeRect && containerNodeRect) {
    const containerTop = containerNodeRect.top - activeNodeRect.top;
    const containerBottom = containerNodeRect.bottom - activeNodeRect.bottom;
    y = Math.min(Math.max(y, containerTop), containerBottom);
  }
  return { ...transform, x, y };
};

export function NewSessionMenu({ onClose, onCreated, editingSession }: {
  onClose: () => void;
  /** 新建成功后回调（编辑已有会话不触发）；用于窄屏收起侧边栏等页面级收尾。 */
  onCreated?: () => void;
  editingSession?: ChatSession | null;
}) {
  const npcs = useStore((s) => s.npcs);
  const worldBooks = useStore((s) => s.worldBooks);
  const addToast = useStore((s) => s.addToast);
  const updateSessionSettings = useStore((s) => s.updateSessionSettings);
  const t = useT();
  const isEditing = Boolean(editingSession?.id);

  const [participantOrder, setParticipantOrder] = useState<number[]>([-1]);
  const [title, setTitle] = useState(editingSession?.title ?? '');
  const [userPersonaNpcId, setUserPersonaNpcId] = useState<number | null>(editingSession?.userPersonaNpcId ?? null);
  const [worldBookId, setWorldBookId] = useState<number | null>(editingSession?.worldBookId ?? null);
  const [turnOrderMode, setTurnOrderMode] = useState<'PRESET' | 'RANDOM'>(editingSession?.turnOrderMode ?? 'PRESET');
  const [mentionOnlyMode, setMentionOnlyMode] = useState(editingSession?.mentionOnlyMode === true);
  const [performanceGuidance, setPerformanceGuidance] = useState(editingSession?.performanceGuidance ?? '');
  const [enableGreeting, setEnableGreeting] = useState(editingSession?.enableGreeting !== false);
  const [saving, setSaving] = useState(false);
  const selectedNpcIds = participantOrder.filter((id) => id !== -1);
  const modeLabel = selectedNpcIds.length === 0 ? t('newSession.notSelected') : selectedNpcIds.length === 1 ? t('newSession.npcChat') : t('newSession.groupChat', { n: selectedNpcIds.length });
  const sensors = useSortableSensors();

  useEffect(() => {
    if (!editingSession?.id) return;
    let cancelled = false;
    (async () => {
      const participants = (await db.participants.where('sessionId').equals(editingSession.id!).toArray()).sort((a, b) => a.seatOrder - b.seatOrder);
      if (!cancelled) {
        setTitle(editingSession.title);
        setUserPersonaNpcId(editingSession.userPersonaNpcId ?? null);
        setWorldBookId(editingSession.worldBookId ?? null);
        setTurnOrderMode(editingSession.turnOrderMode);
        setMentionOnlyMode(editingSession.mentionOnlyMode === true);
        setPerformanceGuidance(editingSession.performanceGuidance ?? '');
        setEnableGreeting(editingSession.enableGreeting !== false);
        setParticipantOrder(participants.map((p) => p.participantId));
      }
    })();
    return () => {
      cancelled = true;
    };
    // 只在会话 id 变化时初始化表单；editingSession 字段变化不应覆盖用户未保存的输入。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingSession?.id]);

  const create = async () => {
    if (saving) return;
    if (selectedNpcIds.length === 0) {
      addToast(t('toast.pickOneNpc'), 'error');
      return;
    }
    setSaving(true);
    try {
      const finalTitle = title.trim() || selectedNpcIds.map((id) => npcs.find((n) => n.id === id)?.name).filter(Boolean).join('、');
      if (isEditing && editingSession?.id) {
        await updateSessionSettings(editingSession.id, {
          title: finalTitle,
          npcIds: selectedNpcIds,
          worldBookId,
          userPersonaNpcId,
          turnOrderMode,
          participantOrder,
          mentionOnlyMode,
          performanceGuidance,
          enableGreeting,
        });
        addToast(t('toast.sessionUpdated'));
        onClose();
        window.dispatchEvent(new CustomEvent('th-manual-four-session-saved'));
        return;
      }
      const sid = selectedNpcIds.length === 1
        ? await createSession('NPC', {
          associatedId: selectedNpcIds[0],
          title: finalTitle,
          worldBookId,
          userPersonaNpcId,
          turnOrderMode,
          participantOrder,
          mentionOnlyMode,
          performanceGuidance,
          enableGreeting,
        })
        : await createSession('GROUP', {
          npcIds: selectedNpcIds,
          title: finalTitle,
          worldBookId,
          userPersonaNpcId,
          turnOrderMode,
          participantOrder,
          mentionOnlyMode,
          performanceGuidance,
          enableGreeting,
        });
      await useStore.getState().refreshSessions();
      useStore.getState().setActiveSession(sid);
      onCreated?.();
      onClose();
      window.dispatchEvent(new CustomEvent('th-opening-session-created'));
    } catch (error) {
      if (isEditing) addToast(t('toast.sessionSaveFailed', { msg: (error as Error).message }), 'error');
      else addToast(t('toast.genFailed', { msg: (error as Error).message }), 'error');
    } finally {
      setSaving(false);
    }
  };

  const addParticipant = (npcId: number) => {
    if (selectedNpcIds.includes(npcId)) {
      addToast(t('toast.dupNpc'), 'error');
      return;
    }
    if (selectedNpcIds.length >= 5) return;
    setParticipantOrder((prev) => [...prev, npcId]);
  };
  const removeParticipant = (npcId: number) => {
    setParticipantOrder((prev) => prev.filter((id) => id !== npcId));
  };
  const onDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    setParticipantOrder((prev) => {
      const from = prev.findIndex((id) => id === active.id);
      const to = prev.findIndex((id) => id === over.id);
      if (from < 0 || to < 0) return prev;
      return arrayMove(prev, from, to);
    });
  };

  const canCreate = selectedNpcIds.length > 0;

  return (
    <Modal onClose={onClose} className="new-session-modal">
      <div className="modal-head">
        <span className="typo-dialog-title">{isEditing ? t('nav.editSession') : t('newSession.title')}</span>
        <button className="icon-btn" onClick={onClose}><Icon name="x" /></button>
      </div>
      <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {/* 标题 */}
        <div className="field">
          <label>{t('newSession.name')}</label>
          <input
            className="input"
            value={title}
            onChange={(e) => setTitle(e.target.value.slice(0, 60))}
            placeholder={selectedNpcIds.length > 0 ? selectedNpcIds.map((id) => npcs.find((n) => n.id === id)?.name).join('、') : t('newSession.unnamed')}
          />
        </div>

        {/* 参与者与顺序 */}
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
            <label className="new-session-section-label">{t('newSession.participants')}</label>
            <span className="tag">{modeLabel}</span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <DndContext sensors={sensors} collisionDetection={closestCenter} modifiers={[restrictToSortList]} onDragEnd={onDragEnd}>
              <SortableContext items={participantOrder} strategy={verticalListSortingStrategy}>
                <div className="sort-list">
                  {participantOrder.map((id) => {
                    const npc = id === -1 ? null : npcs.find((n) => n.id === id) ?? null;
                    return (
                      <ParticipantSortItem
                        key={id}
                        participantId={id}
                        name={id === -1 ? t('common.user') : npc?.name ?? t('newSession.notSelected')}
                        avatarColorOrdinal={npc?.avatarColorOrdinal ?? 0}
                        avatarDataUrl={npc?.avatarDataUrl ?? null}
                        removable={id !== -1}
                        onRemove={() => removeParticipant(id)}
                      />
                    );
                  })}
                </div>
              </SortableContext>
            </DndContext>
            {npcs.length === 0 ? (
              <div className="new-session-warning">
                {t('newSession.noNpcWarn')}
              </div>
            ) : (
              selectedNpcIds.length < 5 && <SlotPicker excluded={selectedNpcIds} onPick={addParticipant} />
            )}
            {selectedNpcIds.length >= 2 && (
              <>
                <div className="new-session-random-row">
                  <div className="field" style={{ gap: 3 }}>
                    <label>{t('chat.sortRandom')}</label>
                    <span className="field-hint">{t('newSession.orderHint')}</span>
                  </div>
                  <label className="switch">
                    <input
                      type="checkbox"
                      checked={turnOrderMode === 'RANDOM'}
                      onChange={(e) => setTurnOrderMode(e.target.checked ? 'RANDOM' : 'PRESET')}
                    />
                    <span className="switch-slider" />
                  </label>
                </div>
                <div className="new-session-random-row">
                  <div className="field" style={{ gap: 3 }}>
                    <label>{t('newSession.mentionOnly')}</label>
                    <span className="field-hint">{t('newSession.mentionOnlyHint')}</span>
                  </div>
                  <label className="switch">
                    <input type="checkbox" checked={mentionOnlyMode} onChange={(e) => setMentionOnlyMode(e.target.checked)} />
                    <span className="switch-slider" />
                  </label>
                </div>
              </>
            )}
            <div className="new-session-random-row">
              <div className="field" style={{ gap: 3 }}>
                <label>{t('newSession.greeting')}</label>
                <span className="field-hint">{t('newSession.greetingHint')}</span>
              </div>
              <label className="switch">
                <input
                  type="checkbox"
                  checked={enableGreeting}
                  onChange={(e) => setEnableGreeting(e.target.checked)}
                />
                <span className="switch-slider" />
              </label>
            </div>
          </div>
        </div>

        {/* 用户人设 */}
        <div className="field">
          <label>{t('newSession.persona')}</label>
          <select className="select" value={userPersonaNpcId ?? ''} onChange={(e) => setUserPersonaNpcId(e.target.value ? Number(e.target.value) : null)}>
            <option value="">{t('newSession.noPersona')}</option>
            {npcs.filter((n) => n.id != null && !selectedNpcIds.includes(n.id!)).map((n) => (
              <option key={n.id} value={n.id!}>{n.name}</option>
            ))}
          </select>
        </div>

        {/* Lorebook */}
        <div className="field">
          <label>{t('newSession.worldbook')}</label>
          <select className="select" value={worldBookId ?? ''} onChange={(e) => setWorldBookId(e.target.value ? Number(e.target.value) : null)}>
            <option value="">{t('newSession.noWorldbook')}</option>
            {worldBooks.map((b) => (
              <option key={b.id} value={b.id!}>{b.name}</option>
            ))}
          </select>
        </div>

        {isEditing && (
          <div className="field">
            <label>{t('newSession.performanceGuidance')}</label>
            <textarea
              data-manual-four-target="guidance"
              className="textarea"
              rows={4}
              value={performanceGuidance}
              onChange={(e) => {
                if (!document.documentElement.hasAttribute('data-manual-four-guidance-readonly')) {
                  setPerformanceGuidance(e.target.value);
                }
              }}
              placeholder={t('newSession.performanceGuidancePlaceholder')}
            />
            <span className="field-hint">{t('newSession.performanceGuidanceHint')}</span>
          </div>
        )}
      </div>
      <div className="modal-foot">
        <button className="btn" onClick={onClose}>{t('common.cancel')}</button>
        <button data-opening-target="create-chat" data-manual-four-target={isEditing ? 'save' : 'create-session'} className="btn btn-primary" disabled={!canCreate || saving} onClick={create}>{isEditing ? t('common.save') : t('common.ok')}</button>
      </div>
    </Modal>
  );
}

function ParticipantSortItem({
  participantId,
  name,
  avatarColorOrdinal,
  avatarDataUrl,
  removable,
  onRemove,
}: {
  participantId: number;
  name: string;
  avatarColorOrdinal: number;
  avatarDataUrl: string | null;
  removable: boolean;
  onRemove: () => void;
}) {
  const t = useT();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: participantId });
  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Translate.toString(transform),
        transition,
        zIndex: isDragging ? 10 : undefined,
        opacity: isDragging ? 0.85 : undefined,
        position: 'relative',
      }}
      className={`sort-item ${isDragging ? 'dragging' : ''}`}
      {...attributes}
      {...listeners}
    >
      <span className="sort-grip">⠿</span>
      <Avatar name={name} colorOrdinal={avatarColorOrdinal} imageUrl={avatarDataUrl} size="xs" />
      <span className="sort-name">{name}</span>
      {!removable && <span className="sort-tag">{t('common.you')}</span>}
      {removable && (
        <button className="npc-slot-x" onClick={(e) => { e.stopPropagation(); onRemove(); }}>
          <Icon name="x" size={11} />
        </button>
      )}
    </div>
  );
}

/** 角色的「+」添加按钮：点击后弹出角色选择（内联小列表） */
function SlotPicker({ excluded, onPick }: { excluded: number[]; onPick: (npcId: number) => void }) {
  const npcs = useStore((s) => s.npcs);
  const t = useT();
  const [open, setOpen] = useState(false);
  const available = npcs.filter((n) => n.id != null && !excluded.includes(n.id!));

  if (available.length === 0) return null;
  return (
    <div className="slot-picker">
      <button
        data-opening-target="add-owner"
        className="npc-slot-add"
        title={t('newSession.addCharTip')}
        onClick={(e) => { e.stopPropagation(); setOpen(!open); }}
      >
        + {t('newSession.addCharTip')}
      </button>
      {open && (
        <div className="slot-picker-menu card">
          {available.map((n) => (
            <button key={n.id} data-opening-target={n.isTavernKeeper ? 'owner-option' : undefined} className="slot-picker-item" onClick={() => { onPick(n.id!); setOpen(false); }}>
              <Avatar name={n.name} colorOrdinal={n.avatarColorOrdinal} imageUrl={n.avatarDataUrl} size="xs" />
              <span>{n.name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
