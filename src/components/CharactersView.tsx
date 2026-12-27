import { lazy, memo, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import {
  DndContext,
  closestCenter,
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
import { useStore } from '../store/store';
import {
  BUILTIN_NPC_AVATAR_URL,
  db,
  isBuiltinTavernHandbook,
} from '../db/database';
import type { NpcCharacter, WorldBook, ToolRecord } from '../types/models';
import { Avatar, Icon, MasonryGrid, Markdown, Modal } from './shared';
import { DeleteConfirmDialog } from './DeleteConfirmDialog';
import { createTavernHarnessCharacterFile, parseCharacterCardFile } from '../core/sillyTavernImporter';
import { createTavernHarnessWorldBookFile, parseWorldBookFile } from '../core/sillyTavernWorldInfo';
import { createTavernHarnessToolRecordFile, parseToolRecordFile } from '../core/toolArchive';
import { saveJsonFile } from '../core/fileDownload';
import { characterBookEntryStats } from '../core/characterBook';
import { jsonErrorLine, setCharacterBookEntriesEnabled } from '../core/characterBookDocument';
import { textPreview } from '../core/textPreview';
import { AVATAR_STORAGE_SIZE, shrinkAvatarDataUrl } from '../core/avatarThumbnail';
import { ALL_BUILTIN_TOOL_NAMES, SKILL_MANAGEMENT_TOOL_NAMES } from '../core/toolDefinitions';
import { useT } from '../core/i18n';
import { unlockAchievement } from '../core/achievements';
import { SkillsManager } from './SkillsManager';

const CharacterBookEditor = lazy(() => import('./CharacterBookEditor'));
const CharacterBookEntryEditor = lazy(() => import('./CharacterBookEntryEditor'));

type WorkshopTab = 'characters' | 'worldbooks' | 'tools' | 'skills';

function ImportFileDialog({ title, description, accept, onClose, onSelect }: {
  title: string;
  description: string;
  accept: string;
  onClose: () => void;
  onSelect: (file: File) => void;
}) {
  const t = useT();
  const fileRef = useRef<HTMLInputElement>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const confirmImport = () => {
    if (!selectedFile) return;
    onClose();
    onSelect(selectedFile);
  };
  return (
    <Modal onClose={onClose} size="compact">
      <div className="modal-head">
        <span className="typo-dialog-title dialog-title-inline">
          <Icon name="import" size={15} /> {title}
        </span>
        <button className="icon-btn" onClick={onClose} aria-label={t('common.close')}><Icon name="x" /></button>
      </div>
      <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <button
          className="btn gameplay-file-btn"
          onClick={() => fileRef.current?.click()}
          style={{ justifyContent: 'center', padding: '14px 12px' }}
        >
          <Icon name="file" size={14} />
          {selectedFile?.name ?? t('workshop.importChooseFile')}
        </button>
        <div className="gameplay-summary">{description}</div>
      </div>
      <div className="modal-foot">
        <button className="btn" onClick={onClose}>{t('common.cancel')}</button>
        <button className="btn btn-primary" disabled={!selectedFile} onClick={confirmImport}>
          <Icon name="import" size={13} /> {t('workshop.importFileAction')}
        </button>
      </div>
      <input
        ref={fileRef}
        type="file"
        accept={accept}
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) setSelectedFile(file);
        }}
      />
    </Modal>
  );
}

// 内置角色「酒馆老板」恒为启用的内置工具
const ALL_DEFAULT_TOOLS: string[] = [...ALL_BUILTIN_TOOL_NAMES];

/** 分享文件建议名：使用对象名 + 类型，去掉路径/文件名非法字符。 */
function exportFileName(name: string, kind: string): string {
  const safe = name.trim().replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40) || 'tavern-harness';
  return `${safe}-${kind}.json`;
}

/** 统一的 Tavern Harness JSON 分享流程：保存文件并提示结果。 */
function useShare() {
  const addToast = useStore((s) => s.addToast);
  const t = useT();
  return async (payload: unknown, fileName: string, name: string) => {
    try {
      const result = await saveJsonFile(payload, fileName);
      if (result === 'canceled') addToast(t('toast.exportCanceled'));
      else addToast(t('toast.shared', { name }));
    } catch (e) {
      addToast(t('toast.shareFailed', { msg: (e as Error).message }), 'error');
    }
  };
}

// ============================================================
// 角色工坊（NPC 管理 / Lorebook / 工具 / 导入与分享）
// 说明：角色卡导入只解析不落库，打开「新建角色」表单预填，
//       由用户手动点保存
// ============================================================

export const CharactersView = memo(function CharactersView({ active = true }: { active?: boolean }) {
  const npcs = useStore((s) => s.npcs);
  const worldBooks = useStore((s) => s.worldBooks);
  const addToast = useStore((s) => s.addToast);
  const t = useT();
  const [tab, setTab] = useState<WorkshopTab>('characters');
  // 懒挂载 + 常驻（与 App.tsx 的 ViewSlot 同一思路）：tab 一旦打开过就不再卸载。
  // 角色卡 / 世界书卡片带着大段文本和头像背景图，反复重建会把排版和解码
  // 成本重复付一遍，表现就是每次切换都卡一下。
  const [mountedTabs, setMountedTabs] = useState<ReadonlySet<WorkshopTab>>(
    () => new Set<WorkshopTab>(['characters']),
  );
  const selectTab = (next: WorkshopTab) => {
    setTab(next);
    setMountedTabs((prev) => (prev.has(next) ? prev : new Set(prev).add(next)));
  };
  const [editing, setEditing] = useState<NpcCharacter | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [showImportDialog, setShowImportDialog] = useState(false);

  const refresh = useStore((s) => s.refreshNpcs);
  const refreshWb = useStore((s) => s.refreshWorldBooks);
  const refreshTools = useStore((s) => s.refreshTools);

  // 视图常驻时按激活状态刷新。
  useEffect(() => {
    if (!active) return;
    void refresh();
    void refreshWb();
    void refreshTools();
  }, [active, refresh, refreshWb, refreshTools]);

  const handleImport = async (file: File) => {
    try {
      const draft = await parseCharacterCardFile(file);
      const avatarDataUrl = await shrinkAvatarDataUrl(draft.character.avatarDataUrl, AVATAR_STORAGE_SIZE);
      setEditing({ ...draft.character, avatarDataUrl, id: undefined });
      setIsNew(true);
      addToast(t('toast.importedChar', { name: draft.character.name, version: draft.version }));
    } catch (e) {
      addToast(t('toast.importFailed', { msg: (e as Error).message }), 'error');
    }
  };

  return (
    <div className="view-page workshop-page">
      <div className="view-col">
        <div>
          <h2 className="view-title">{t('workshop.title')}</h2>
          <p className="view-sub">{t('workshop.sub')}</p>
        </div>
        <div className="side-nav view-tabs" data-hscroll>
          <button data-manual-two-target="characters-tab" className={`nav-chip ${tab === 'characters' ? 'active' : ''}`} onClick={() => selectTab('characters')}>
            {t('workshop.tabCharacters')}
          </button>
          <button className={`nav-chip ${tab === 'worldbooks' ? 'active' : ''}`} onClick={() => selectTab('worldbooks')}>
            {t('workshop.tabWorldbooks')}
          </button>
          <button data-manual-three-target="tools-tab" className={`nav-chip ${tab === 'tools' ? 'active' : ''}`} onClick={() => selectTab('tools')}>
            {t('workshop.tabToolRecords')}
          </button>
          <button className={`nav-chip ${tab === 'skills' ? 'active' : ''}`} onClick={() => selectTab('skills')}>
            {t('workshop.tabSkills')}
          </button>
        </div>

        <div className="workshop-tab-panel" data-active={tab === 'characters' ? 'true' : 'false'}>
          <CharacterGrid
            npcs={npcs}
            onEdit={(n, isNew) => {
              setEditing(n);
              setIsNew(isNew);
            }}
            onImportCard={() => setShowImportDialog(true)}
          />
        </div>
        <div className="workshop-tab-panel" data-active={tab === 'worldbooks' ? 'true' : 'false'}>
          {mountedTabs.has('worldbooks') && <WorldBookList books={worldBooks} onChanged={refreshWb} />}
        </div>
        <div className="workshop-tab-panel" data-active={tab === 'tools' ? 'true' : 'false'}>
          {mountedTabs.has('tools') && <ToolRecordList />}
        </div>
        <div className="workshop-tab-panel" data-active={tab === 'skills' ? 'true' : 'false'}>
          {mountedTabs.has('skills') && <SkillsManager active={active && tab === 'skills'} />}
        </div>
      </div>
      {showImportDialog && (
        <ImportFileDialog
          title={t('workshop.importChar')}
          description={t('workshop.importCharDialogDescription')}
          accept="image/png,application/json,.json"
          onClose={() => setShowImportDialog(false)}
          onSelect={(file) => void handleImport(file)}
        />
      )}

      {editing && (
        <CharacterEditorModal
          npc={editing}
          isNew={isNew}
          onClose={() => {
            setEditing(null);
          }}
          onSaved={() => {
            refresh();
            setEditing(null);
          }}
        />
      )}
    </div>
  );
});

// ---------------- 角色网格 ----------------

function CharacterGrid({ npcs, onEdit, onImportCard }: { npcs: NpcCharacter[]; onEdit: (n: NpcCharacter, isNew: boolean) => void; onImportCard: () => void }) {
  const addToast = useStore((s) => s.addToast);
  const tools = useStore((s) => s.tools);
  const t = useT();
  const share = useShare();
  const [pendingDelete, setPendingDelete] = useState<NpcCharacter | null>(null);

  /** 启用的工具数量：只统计仍然存在的工具，避免已删除工具留下计数。 */
  const enabledToolCount = (npc: NpcCharacter) => {
    const existing = new Set(tools.map((tool) => tool.name));
    return (npc.enabledToolNames ?? []).filter((name) => existing.has(name)).length;
  };

  const deleteNpc = async (n: NpcCharacter) => {
    await db.npcs.delete(n.id!);
    useStore.getState().refreshNpcs();
    addToast(t('toast.charDeleted', { name: n.name }));
  };

  return (
    <div>
      <div className="workshop-section-actions-row">
        <div className="workshop-section-actions">
          <button
            data-manual-two-target="new-character"
            className="session-new-btn workshop-new-action"
            onClick={() =>
              onEdit(
                {
                  name: '',
                  prompt: '',
                  greeting: '',
                  alternateGreetings: [],
                  avatarColorOrdinal: Math.floor(Math.random() * 6),
                  avatarDataUrl: null,
                  enabledToolNames: [],
                  isBuiltIn: false,
                  createdAt: Date.now(),
                },
                true
              )
            }
          >
            <Icon name="plus" size={13} /> {t('workshop.newChar')}
          </button>
          <button data-manual-two-target="png-import" className="btn btn-primary btn-sm" onClick={onImportCard} title={t('workshop.importCharTip')}>
            <img className="btn-logo-icon" src="/sillytavern-logo.png" alt="" /> {t('workshop.importChar')}
          </button>
        </div>
      </div>
      <div className="workshop-section-toolbar">
        <span className="group-label">{t('workshop.charCount', { n: npcs.length })}</span>
      </div>
      <MasonryGrid>
        {npcs.map((n) => (
          <div key={n.id} className="char-card fade-up">
            <div className="cname">
              <Avatar name={n.name} colorOrdinal={n.avatarColorOrdinal} imageUrl={n.avatarDataUrl} size="xs" />
              <ScrollingCardName name={n.name} />
              {n.isBuiltIn && <span className="tag">{t('common.builtin')}</span>}
            </div>
            <div className="cgreet">{textPreview(n.greeting) || t('workshop.noGreeting')}</div>
            {/* 工具区固定渲染（哪怕无工具），保证所有卡片高度一致：只显示启用数量 */}
            <div className="cmeta">{t('workshop.charToolCount', { n: enabledToolCount(n) })}</div>
            <div className="cactions">
              <button className="btn btn-sm" onClick={() => onEdit(n, false)}><Icon name="settings" size={12} /> {t('workshop.browseEdit')}</button>
              <button
                className="btn btn-sm"
                onClick={() => void share(createTavernHarnessCharacterFile(n), exportFileName(n.name, 'character'), n.name)}
                title={t('workshop.shareCharTip')}
              >
                <Icon name="share" size={12} />
              </button>
              <button className="btn btn-sm btn-danger" onClick={() => setPendingDelete(n)} disabled={n.isBuiltIn} title={n.isBuiltIn ? t('workshop.protectedTip') : t('common.delete')}>
                <Icon name="trash" size={12} />
              </button>
            </div>
          </div>
        ))}
      </MasonryGrid>
      {pendingDelete && (
        <DeleteConfirmDialog
          title={t('workshop.deleteCharTitle')}
          itemName={pendingDelete.name}
          onCancel={() => setPendingDelete(null)}
          onConfirm={() => deleteNpc(pendingDelete)}
        />
      )}
    </div>
  );
}

// ---------------- 角色编辑器 ----------------

function CharacterEditorModal({ npc, isNew, onClose, onSaved }: { npc: NpcCharacter; isNew: boolean; onClose: () => void; onSaved: () => void }) {
  const t = useT();
  const [name, setName] = useState(npc.name);
  const [prompt, setPrompt] = useState(npc.prompt);
  const [characterBook, setCharacterBook] = useState(npc.characterBook ?? '');
  const [editorTab, setEditorTab] = useState<'character' | 'knowledge'>('character');
  // 知识库默认使用条目化的普通模式；开启后才是原始 JSON 编辑。
  const [knowledgeProMode, setKnowledgeProMode] = useState(false);
  const [renderMarkdown, setRenderMarkdown] = useState(npc.isBuiltIn);
  // 多个开场白：第一个保存在 greeting，其余保存在 alternateGreetings
  const [greetings, setGreetings] = useState<string[]>([npc.greeting, ...(npc.alternateGreetings ?? [])]);
  // 内置角色「酒馆老板」的头像锁定为内置图标
  const [avatarDataUrl, setAvatarDataUrl] = useState<string | null>(
    npc.isBuiltIn ? BUILTIN_NPC_AVATAR_URL : npc.avatarDataUrl ?? null,
  );
  // 工具启用状态：内置角色「酒馆老板」的内置工具恒为启用（不可取消），自定义工具可自由开关。
  const [enabledToolNames, setEnabledToolNames] = useState<string[]>(() => {
    const current = Array.isArray(npc.enabledToolNames) ? npc.enabledToolNames : [];
    if (!npc.isBuiltIn) return current;
    return [...new Set([...current, ...ALL_DEFAULT_TOOLS])];
  });
  const [tools, setTools] = useState<ToolRecord[]>([]);
  const addToast = useStore((s) => s.addToast);
  const storeTools = useStore((s) => s.tools);

  useEffect(() => {
    setTools(storeTools);
  }, [storeTools]);

  const resetToDefault = () => {
    setName(npc.name);
    if (!npc.isBuiltIn) {
      setPrompt(t('builtinNpc.prompt'));
      setGreetings([t('builtinNpc.greeting')]);
    }
    setEnabledToolNames([...ALL_DEFAULT_TOOLS]);
  };

  const save = async () => {
    if (!name.trim()) {
      addToast(t('toast.nameRequired'), 'error');
      return;
    }
    const characterBookInvalidLine = jsonErrorLine(characterBook);
    if (characterBookInvalidLine != null) {
      addToast(t('toast.characterBookInvalidJson', { line: characterBookInvalidLine }), 'error');
      return;
    }
    // 清理空白/重复项：第一项作为主开场白，其余作为备用
    const cleaned = greetings.map((g) => g.trim()).filter((g, i, arr) => g && arr.indexOf(g) === i);
    // 内置角色只有工具可调，其余字段保持内置内容不变；内置工具恒为启用。
    const finalToolNames = npc.isBuiltIn
      ? [...new Set([...enabledToolNames, ...ALL_DEFAULT_TOOLS])]
      : enabledToolNames;
    const npcData = npc.isBuiltIn
      ? { enabledToolNames: finalToolNames }
      : {
          name: name.trim(),
          prompt,
          characterBook: characterBook.trim() || undefined,
          greeting: cleaned[0] ?? '',
          alternateGreetings: cleaned.slice(1),
          avatarDataUrl,
          enabledToolNames: finalToolNames,
        };
    if (isNew) {
      await db.npcs.add({
        ...npc,
        ...npcData,
      });
      await unlockAchievement('creator');
      addToast(t('toast.charCreated', { name }));
    } else {
      await db.npcs.update(npc.id!, npcData);
      addToast(t('toast.charUpdated', { name }));
    }
    onSaved();
  };

  // 工具分组：自定义（含导入）与内置。内置角色的内置工具锁定。
  const toolGroups = [
    { key: 'custom', labelKey: 'workshop.toolRecordGroupCustom', items: tools.filter((tool) => !tool.isBuiltIn) },
    { key: 'builtin', labelKey: 'workshop.toolRecordGroupBuiltin', items: tools.filter((tool) => tool.isBuiltIn) },
  ];

  const toggleTool = (tool: string) => {
    // 内置角色的内置工具锁定为启用，只有自定义工具可开关。
    if (npc.isBuiltIn && ALL_DEFAULT_TOOLS.includes(tool)) return;
    setEnabledToolNames((prev) =>
      prev.includes(tool) ? prev.filter((s) => s !== tool) : [...prev, tool]
    );
  };

  return (
    <Modal onClose={onClose} className="modal-editor editor-modal-with-tabs character-editor-modal">
      <div className="modal-head">
            <span className="typo-dialog-title">{isNew ? t('workshop.newCharTitle') : t('workshop.editCharTitle')}</span>
            <div className="raw-tabs">
              <button className={`raw-tab ${editorTab === 'character' ? 'active' : ''}`} onPointerDown={(event) => event.preventDefault()} onClick={() => setEditorTab('character')}>{t('workshop.characterTab')}</button>
              <button
                className={`raw-tab ${editorTab === 'knowledge' ? 'active' : ''}`}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => setEditorTab('knowledge')}
              >
                {t('workshop.knowledgeTab')}
              </button>
            </div>
            <div className="modal-head-actions">
              {editorTab === 'knowledge' ? (
                <div className="raw-wrap-toggle knowledge-mode-toggle">
                  <span className="raw-wrap-label">{t('workshop.knowledgeProMode')}</span>
                  <label className="switch" title={t('workshop.knowledgeProModeTip')}>
                    <input
                      type="checkbox"
                      checked={knowledgeProMode}
                      onChange={(e) => setKnowledgeProMode(e.target.checked)}
                      aria-label={t('workshop.knowledgeProMode')}
                    />
                    <span className="switch-slider" />
                  </label>
                </div>
              ) : (
                <div className="raw-wrap-toggle">
                  <span className="raw-wrap-label">{t('workshop.wbMarkdownRender')}</span>
                  <label className={`switch${npc.isBuiltIn ? ' disabled' : ''}`}>
                    <input
                      type="checkbox"
                      checked={renderMarkdown}
                      disabled={npc.isBuiltIn}
                      onChange={(e) => setRenderMarkdown(e.target.checked)}
                    />
                    <span className="switch-slider" />
                  </label>
                </div>
              )}
              <button data-manual-two-target="close-character" className="icon-btn" onClick={onClose}><Icon name="x" /></button>
            </div>
          </div>
          <div className="modal-body character-editor-body">
            <div className={`character-editor-tab-panel ${editorTab === 'character' ? 'active' : ''}`}>
            <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
              <Avatar name={name || t('chat.speakerChar')} colorOrdinal={npc.avatarColorOrdinal} imageUrl={avatarDataUrl} size="sm" />
              <div style={{ display: 'flex', gap: 8 }}>
                <label
                  data-manual-two-target="avatar"
                  className={`btn btn-sm${npc.isBuiltIn ? ' disabled' : ''}`}
                  style={{ cursor: npc.isBuiltIn ? 'not-allowed' : 'pointer', position: 'relative' }}
                  title={npc.isBuiltIn ? t('workshop.protectedTip') : undefined}
                >
                  {t('workshop.uploadAvatar')}
                  <input
                    type="file"
                    accept="image/*"
                    hidden
                    disabled={npc.isBuiltIn}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) {
                        const reader = new FileReader();
                        reader.onload = () => {
                          const raw = reader.result as string;
                          void shrinkAvatarDataUrl(raw, AVATAR_STORAGE_SIZE).then((url) => setAvatarDataUrl(url));
                        };
                        reader.readAsDataURL(f);
                      }
                    }}
                  />
                </label>
                {avatarDataUrl && (
                  <button
                    className="btn btn-sm btn-ghost"
                    disabled={npc.isBuiltIn}
                    title={npc.isBuiltIn ? t('workshop.protectedTip') : undefined}
                    onClick={() => setAvatarDataUrl(null)}
                  >
                    {t('common.clear')}
                  </button>
                )}
              </div>
            </div>
            <div data-manual-two-target="name" className="field">
              <label>{t('workshop.name')}</label>
              {npc.isBuiltIn
                ? <div className="tool-detail-text">{name}</div>
                : <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={t('workshop.charNamePh')} />}
            </div>
            <div data-manual-two-target="prompt" className="field prompt-field">
              <label>{t('workshop.promptLabel')}</label>
              {npc.isBuiltIn ? (
                <div className="tool-detail-text char-prompt-render-pane">{prompt || t('workshop.promptPh')}</div>
              ) : !renderMarkdown ? (
                <textarea className="textarea grow-textarea" value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder={t('workshop.promptPh')} />
              ) : (
                <div className="bubble preview-scroll wb-render-pane char-prompt-render-pane">
                  {prompt ? <Markdown text={prompt} /> : <span className="typo-label text-muted">{t('workshop.promptPh')}</span>}
                </div>
              )}
            </div>
            <div data-manual-two-target="greeting" className="field" style={{ flexShrink: 0 }}>
              <label>
                {t('workshop.greetingLabel')}
                {!npc.isBuiltIn && <span> {t('workshop.greetingRandomHint')}</span>}
              </label>
              {greetings.map((g, i) => (
                <div key={i} className="greeting-input">
                  {npc.isBuiltIn ? (
                    <div className="tool-detail-text greeting-render-pane">{g || t('workshop.greetingPh')}</div>
                  ) : !renderMarkdown ? (
                    <textarea
                      className="textarea grow-textarea greeting-grow"
                      value={g}
                      onChange={(e) => setGreetings((prev) => prev.map((x, j) => (j === i ? e.target.value : x)))}
                      placeholder={t('workshop.greetingPh')}
                    />
                  ) : (
                    <div className="bubble preview-scroll wb-render-pane greeting-render-pane">
                      {g ? <Markdown text={g} /> : <span className="typo-label text-muted">{t('workshop.greetingPh')}</span>}
                    </div>
                  )}
                  {!renderMarkdown && !npc.isBuiltIn && (
                    <button
                      className="icon-btn greeting-del"
                      title={t('common.delete')}
                      onClick={() => setGreetings((prev) => prev.filter((_, j) => j !== i))}
                    >
                      <Icon name="x" size={13} />
                    </button>
                  )}
                </div>
              ))}
              {!renderMarkdown && !npc.isBuiltIn && (
                <button data-manual-two-target="add-greeting" className="btn btn-sm btn-ghost" style={{ alignSelf: 'flex-start' }} onClick={() => setGreetings((prev) => [...prev, ''])}>
                  <Icon name="plus" size={12} /> {t('workshop.addAltGreeting')}
                </button>
              )}
            </div>
            {/* 启用工具：从卡片移入编辑页，按「自定义工具 / 内置工具」分组 */}
            <div data-manual-two-target="tools" className="field" style={{ flexShrink: 0 }}>
              <label>{t('workshop.enableTools', { a: enabledToolNames.filter((s) => tools.some((t) => t.name === s)).length, b: tools.length })}</label>
              {tools.length === 0 ? (
                <div className="typo-label text-muted">{t('workshop.noTools')}</div>
              ) : (
                <div className="tool-list-scroll">
                  {toolGroups.map((g) => (
                    <div key={g.key} className="tool-group-block">
                      <span className="group-label" style={{ margin: '0 0 6px' }}>{t(g.labelKey, { n: g.items.length })}</span>
                      {g.items.length === 0 ? (
                        <span className="typo-label text-muted">{t('workshop.noTools')}</span>
                      ) : g.items.map((tool) => {
                        // 内置角色的内置工具锁定为勾选且不可操作
                        const skillManagementTool = (SKILL_MANAGEMENT_TOOL_NAMES as readonly string[]).includes(tool.name);
                        const unavailable = skillManagementTool && !npc.isTavernKeeper;
                        const locked = (npc.isBuiltIn && tool.isBuiltIn) || unavailable;
                        const checked = enabledToolNames.includes(tool.name);
                        return (
                          <label
                            key={tool.name}
                            className={`tool-tag ${checked ? '' : 'locked'}`}
                            title={unavailable ? t('workshop.skillManagementKeeperOnly') : undefined}
                            style={{
                              cursor: locked ? 'not-allowed' : 'pointer',
                              opacity: locked ? 0.6 : 1,
                              display: 'inline-flex',
                              gap: 4,
                              alignItems: 'center',
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={locked}
                              onChange={() => toggleTool(tool.name)}
                              style={{ accentColor: 'var(--primary)' }}
                            />
                            {tool.name}
                          </label>
                        );
                      })}
                    </div>
                  ))}
                </div>
              )}
            </div>
            </div>
            <div className={`character-editor-tab-panel knowledge-tab ${editorTab === 'knowledge' ? 'active' : ''}`}>
              <div className="field prompt-field character-book-field">
                <label>{t('workshop.characterBookLabel')}</label>
                <Suspense fallback={<div className="character-book-editor-loading" />}>
                  {knowledgeProMode ? (
                    <CharacterBookEditor
                      value={characterBook}
                      onChange={npc.isBuiltIn ? undefined : setCharacterBook}
                      placeholder={t('workshop.characterBookPh')}
                      readOnly={npc.isBuiltIn}
                    />
                  ) : (
                    <CharacterBookEntryEditor
                      value={characterBook}
                      onChange={npc.isBuiltIn ? undefined : setCharacterBook}
                      readOnly={npc.isBuiltIn}
                      onSwitchToPro={() => setKnowledgeProMode(true)}
                    />
                  )}
                </Suspense>
              </div>
            </div>
          </div>
          <div className="modal-foot">
            {npc.isBuiltIn && (
              <button className="btn" type="button" onClick={resetToDefault} title={t('workshop.resetCharTip')}>
                <Icon name="refresh" size={12} /> {t('workshop.resetChar')}
              </button>
            )}
            <button className="btn" onClick={onClose}>{t('common.cancel')}</button>
            <button className="btn btn-primary" type="button" onPointerDown={(event) => event.preventDefault()} onClick={save}>{t('common.save')}</button>
          </div>
    </Modal>
  );
}

// ---------------- Lorebook ----------------

type WorldBookDraft = WorldBook | {
  name: string;
  content: string;
  characterBook?: string;
  imageUri: null;
  createdAt: number;
};

function WorldBookList({ books, onChanged }: {
  books: WorldBook[];
  onChanged: () => void;
}) {
  const addToast = useStore((s) => s.addToast);
  const t = useT();
  const share = useShare();
  const [editing, setEditing] = useState<WorldBookDraft | null>(null);
  const [editorTab, setEditorTab] = useState<'worldbook' | 'knowledge'>('worldbook');
  const [pendingDelete, setPendingDelete] = useState<WorldBook | null>(null);
  const [showImportDialog, setShowImportDialog] = useState(false);
  const statsByBook = useMemo(() => {
    const map = new Map<number, { total: number; enabled: number }>();
    for (const book of books) {
      if (book.id != null) map.set(book.id, characterBookEntryStats(book.characterBook));
    }
    return map;
  }, [books]);

  const closeEditor = () => {
    setEditing(null);
  };

  const openEditor = (draft: WorldBookDraft, tab: 'worldbook' | 'knowledge' = 'worldbook') => {
    setEditorTab(tab);
    setEditing(draft);
  };

  const saveWb = async (name: string, content: string, characterBook: string) => {
    const knowledge = characterBook.trim();
    if (!name.trim()) {
      addToast(t('toast.wbNameRequired'), 'error');
      return;
    }
    if (!content.trim() && !knowledge) {
      addToast(t('toast.wbNameContentRequired'), 'error');
      return;
    }
    const knowledgeInvalidLine = jsonErrorLine(knowledge);
    if (knowledgeInvalidLine != null) {
      addToast(t('toast.knowledgeInvalidJson', { line: knowledgeInvalidLine }), 'error');
      return;
    }
    const data = {
      name: name.trim(),
      content,
      characterBook: knowledge || undefined,
    };
    if (editing && 'id' in editing && editing.id != null) {
      if (isBuiltinTavernHandbook(editing)) return;
      await db.worldBooks.update(editing.id, data);
      addToast(t('toast.wbUpdated'));
    } else {
      await db.worldBooks.add({ ...data, imageUri: null, createdAt: Date.now() });
      await unlockAchievement('creator');
      addToast(t('toast.wbCreated'));
    }
    setEditing(null);
    onChanged();
  };

  const importWorldInfo = async (file: File) => {
    try {
      const imported = await parseWorldBookFile(file, t('workshop.importedWbName'));
      // 与 PNG 角色卡导入一致：只预填草稿，由用户确认后保存。
      openEditor({
        name: imported.name,
        content: imported.content,
        characterBook: imported.characterBook,
        imageUri: null,
        createdAt: Date.now(),
      }, 'knowledge');
      addToast(t('toast.wbImported', {
        name: imported.name,
        total: imported.entryCount,
        enabled: imported.enabledEntryCount,
      }));
    } catch (e) {
      addToast(t('toast.wbImportFailed', { msg: (e as Error).message }), 'error');
    }
  };

  const deleteWb = async (b: WorldBook) => {
    if (isBuiltinTavernHandbook(b)) return;
    await db.worldBooks.delete(b.id!);
    addToast(t('toast.wbDeleted'));
    onChanged();
  };

  return (
    <div>
      <div className="workshop-section-actions-row">
        <div className="workshop-section-actions">
          <button className="session-new-btn workshop-new-action" onClick={() => openEditor({ name: '', content: '', imageUri: null, createdAt: Date.now() })}>
            <Icon name="plus" size={13} /> {t('workshop.newWb')}
          </button>
          <button className="btn btn-primary btn-sm" onClick={() => setShowImportDialog(true)} title={t('workshop.importWbTip')}>
            <img className="btn-logo-icon" src="/sillytavern-logo.png" alt="" /> {t('workshop.importWb')}
          </button>
        </div>
      </div>
      <div className="workshop-section-toolbar">
        <span className="group-label">{t('workshop.wbCount', { n: books.length })}</span>
      </div>
      {showImportDialog && (
        <ImportFileDialog
          title={t('workshop.importWb')}
          description={t('workshop.importWbDialogDescription')}
          accept="application/json,.json"
          onClose={() => setShowImportDialog(false)}
          onSelect={(file) => void importWorldInfo(file)}
        />
      )}
      {books.length === 0 && (
        <div className="empty-state">
          <div className="big">📖</div>
          {t('workshop.wbEmpty')}
        </div>
      )}
      <MasonryGrid>
        {books.map((b) => {
          const isBuiltin = isBuiltinTavernHandbook(b);
          const knowledge = (b.id != null ? statsByBook.get(b.id) : undefined) ?? { total: 0, enabled: 0 };
          const meta = [
            b.content ? t('workshop.wbChars', { n: b.content.length }) : '',
            knowledge.total > 0 ? t('workshop.wbKnowledgeMeta', { enabled: knowledge.enabled, total: knowledge.total }) : '',
          ].filter(Boolean).join(' · ');
          return (
            <div key={b.id} className="char-card wb-card fade-up">
              <div className="cname">
                <span className="character-book-icon">📖</span>
                <ScrollingCardName name={b.name} />
                {isBuiltin && <span className="tag">{t('common.builtin')}</span>}
              </div>
              <div className="wcontent">{textPreview(b.content) || t('workshop.wbNoContent')}</div>
              <div className="cmeta">{meta}</div>
              <div className="cactions">
                <button className="btn btn-sm" onClick={() => openEditor(b)}><Icon name="settings" size={12} /> {t('workshop.browseEdit')}</button>
                <button
                  className="btn btn-sm"
                  onClick={() => void share(createTavernHarnessWorldBookFile(b), exportFileName(b.name, 'worldbook'), b.name)}
                  title={t('workshop.shareWbTip')}
                >
                  <Icon name="share" size={12} />
                </button>
                <button
                  className="btn btn-sm btn-danger"
                  onClick={() => setPendingDelete(b)}
                  disabled={isBuiltin}
                  title={isBuiltin ? t('workshop.protectedTip') : t('common.delete')}
                >
                  <Icon name="trash" size={12} />
                </button>
              </div>
            </div>
          );
        })}
      </MasonryGrid>

      {pendingDelete && (
        <DeleteConfirmDialog
          title={t('workshop.deleteWbTitle')}
          itemName={pendingDelete.name}
          onCancel={() => setPendingDelete(null)}
          onConfirm={() => deleteWb(pendingDelete)}
        />
      )}

      {editing && (
        <Modal onClose={closeEditor} className="modal-editor editor-modal-with-tabs">
          <WorldBookForm
            initial={editing}
            tab={editorTab}
            onTabChange={setEditorTab}
            onSave={saveWb}
            onClose={closeEditor}
          />
        </Modal>
      )}
    </div>
  );
}

function ScrollingCardName({ name }: { name: string }) {
  const containerRef = useRef<HTMLSpanElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const [overflowing, setOverflowing] = useState(false);

  useEffect(() => {
    const updateOverflow = () => {
      setOverflowing((textRef.current?.scrollWidth ?? 0) > (containerRef.current?.clientWidth ?? 0));
    };
    updateOverflow();
    const observer = new ResizeObserver(updateOverflow);
    if (containerRef.current) observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, [name]);

  return (
    <span ref={containerRef} className={`cname-text card-name-scroll${overflowing ? ' is-overflowing' : ''}`}>
      <span ref={textRef} className="card-name-scroll-text">{name}</span>
      {overflowing && <span className="card-name-scroll-text card-name-scroll-copy" aria-hidden="true">{name}</span>}
    </span>
  );
}

function WorldBookForm({
  initial,
  tab,
  onTabChange,
  onSave,
  onClose,
}: {
  initial: WorldBookDraft;
  tab: 'worldbook' | 'knowledge';
  onTabChange: (tab: 'worldbook' | 'knowledge') => void;
  onSave: (n: string, c: string, k: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const isBuiltin = isBuiltinTavernHandbook(initial);
  const [name, setName] = useState(initial.name);
  const [content, setContent] = useState(initial.content);
  const [characterBook, setCharacterBook] = useState(initial.characterBook ?? '');
  const [renderMarkdown, setRenderMarkdown] = useState(isBuiltin);
  // 知识库默认使用条目化的普通模式；开启后才是原始 JSON 编辑。
  const [knowledgeProMode, setKnowledgeProMode] = useState(false);
  // 知识库标签打开过就保持挂载（切走时仅隐藏）：再次切回不必重建整列条目卡片。
  const [knowledgeVisited, setKnowledgeVisited] = useState(tab === 'knowledge');
  const changeTab = (next: 'worldbook' | 'knowledge') => {
    if (next === 'knowledge') setKnowledgeVisited(true);
    onTabChange(next);
  };
  const knowledge = useMemo(() => characterBookEntryStats(characterBook), [characterBook]);
  const isEditing = 'id' in initial && initial.id != null;

  /** 批量启用/停用知识库条目（SillyTavern 导入的条目可能默认停用）。 */
  const setAllEntriesEnabled = (enabled: boolean) => {
    const next = setCharacterBookEntriesEnabled(characterBook, enabled);
    if (next != null) setCharacterBook(next);
  };
  return (
    <>
      <div className="modal-head">
        <span className="typo-dialog-title">
          {isEditing ? t('workshop.editWbTitle') : t('workshop.newWbTitle')}
        </span>
        <div className="raw-tabs">
          <button className={`raw-tab ${tab === 'worldbook' ? 'active' : ''}`} onClick={() => changeTab('worldbook')}>
            {t('workshop.worldBookTab')}
          </button>
          <button className={`raw-tab ${tab === 'knowledge' ? 'active' : ''}`} onClick={() => changeTab('knowledge')}>
            {t('workshop.knowledgeTab')}
          </button>
        </div>
        <div className="modal-head-actions">
          {tab === 'worldbook' ? (
            <div className="raw-wrap-toggle">
              <span className="raw-wrap-label">{t('workshop.wbMarkdownRender')}</span>
              <label className={`switch${isBuiltin ? ' disabled' : ''}`}>
                <input
                  type="checkbox"
                  checked={renderMarkdown}
                  disabled={isBuiltin}
                  onChange={(e) => setRenderMarkdown(e.target.checked)}
                />
                <span className="switch-slider" />
              </label>
            </div>
          ) : (
            <div className="raw-wrap-toggle knowledge-mode-toggle">
              <span className="raw-wrap-label">{t('workshop.knowledgeProMode')}</span>
              <label className="switch" title={t('workshop.knowledgeProModeTip')}>
                <input
                  type="checkbox"
                  checked={knowledgeProMode}
                  onChange={(e) => setKnowledgeProMode(e.target.checked)}
                  aria-label={t('workshop.knowledgeProMode')}
                />
                <span className="switch-slider" />
              </label>
            </div>
          )}
          <button className="icon-btn" onClick={onClose}><Icon name="x" /></button>
        </div>
      </div>
      <div className={`modal-body ${tab === 'knowledge' ? 'knowledge-tab' : ''}`}>
        {tab === 'worldbook' && <>
          <div className="field">
            <label>{t('workshop.wbName')}</label>
            {isBuiltin
              ? <div className="tool-detail-text">{name}</div>
              : <input
                  className="input"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t('workshop.wbNamePh')}
                />}
          </div>
          <div className="field" style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
            <label>{t('workshop.wbContentLabel')}</label>
            {!renderMarkdown ? (
              isBuiltin
                ? <div className="bubble preview-scroll wb-render-pane"><Markdown text={content} /></div>
                : <textarea className="textarea grow-textarea" value={content} onChange={(e) => setContent(e.target.value)} placeholder={t('workshop.wbContentPh')} />
            ) : (
              <div className="bubble preview-scroll wb-render-pane">
                {content ? <Markdown text={content} /> : <span className="typo-label text-muted">{t('workshop.wbContentPh')}</span>}
              </div>
            )}
          </div>
        </>}
        {knowledgeVisited && (
          <div
            className="field prompt-field character-book-field"
            style={tab === 'knowledge' ? undefined : { display: 'none' }}
          >
            <label>{t('workshop.wbKnowledgeLabel')}</label>
            {knowledgeProMode && knowledge.total > 0 && !isBuiltin && (
              <div className="knowledge-bulk-actions">
                <span>{t('workshop.wbKnowledgeMeta', { enabled: knowledge.enabled, total: knowledge.total })}</span>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setAllEntriesEnabled(true)}>
                  {t('workshop.knowledgeEnableAll')}
                </button>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setAllEntriesEnabled(false)}>
                  {t('workshop.knowledgeDisableAll')}
                </button>
              </div>
            )}
            <Suspense fallback={<div className="character-book-editor-loading" />}>
              {knowledgeProMode ? (
                <CharacterBookEditor
                  value={characterBook}
                  onChange={isBuiltin ? undefined : setCharacterBook}
                  placeholder={t('workshop.wbKnowledgePh')}
                  readOnly={isBuiltin}
                />
              ) : (
                <CharacterBookEntryEditor
                  value={characterBook}
                  onChange={isBuiltin ? undefined : setCharacterBook}
                  readOnly={isBuiltin}
                  onSwitchToPro={() => setKnowledgeProMode(true)}
                />
              )}
            </Suspense>
          </div>
        )}
      </div>
      <div className="modal-foot">
        <button className="btn" onClick={onClose}>{t('common.cancel')}</button>
        <button
          className="btn btn-primary"
          type="button"
          disabled={isBuiltin}
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => onSave(name, content, characterBook)}
        >
          {t('common.save')}
        </button>
      </div>
    </>
  );
}

// ---------------- 工具 ----------------

/** 工具来源排序：内置 → 自定义 → 导入（组内保持 DB 顺序） */
function toolOrigin(t: ToolRecord): 'builtin' | 'custom' | 'imported' {
  return t.origin ?? (t.isBuiltIn ? 'builtin' : 'custom');
}

/** 保留在分组内的横向（拖动过程中，卡片实际拖动时不会离开组） */
function ToolRecordList() {
  const tools = useStore((s) => s.tools);
  const addToast = useStore((s) => s.addToast);
  const t = useT();
  const share = useShare();
  const refresh = useStore((s) => s.refreshTools);
  const refreshNpcs = useStore((s) => s.refreshNpcs);
  const [pendingDelete, setPendingDelete] = useState<ToolRecord | null>(null);
  const [detail, setDetail] = useState<ToolRecord | null>(null);
  const [importDraft, setImportDraft] = useState<ToolRecord | null>(null);
  const [showImportDialog, setShowImportDialog] = useState(false);

  const [custom, setCustom] = useState<ToolRecord[]>([]);
  const [builtin, setBuiltin] = useState<ToolRecord[]>([]);

  // 从 store 同步分组：自定义与导入合并为一组（导入来源用 tag 区分），内置单独一组。
  useEffect(() => {
    setCustom(tools.filter((tt) => toolOrigin(tt) !== 'builtin'));
    setBuiltin(tools.filter((tt) => toolOrigin(tt) === 'builtin'));
  }, [tools]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const sensors = useSortableSensors();

  const deleteTool = async (tt: ToolRecord) => {
    await db.transaction('rw', db.tools, db.npcs, async () => {
      await db.tools.delete(tt.id!);
      const npcs = await db.npcs.toArray();
      await Promise.all(npcs
        .filter((npc) => npc.enabledToolNames.includes(tt.name))
        .map((npc) => db.npcs.update(npc.id!, {
          enabledToolNames: npc.enabledToolNames.filter((toolName) => toolName !== tt.name),
        })));
    });
    await Promise.all([refresh(), refreshNpcs()]);
    addToast(t('toast.toolRecordDeleted'));
  };

  const importToolRecord = async (file: File) => {
    try {
      const parsed = await parseToolRecordFile(file);
      setImportDraft({
        ...parsed,
        displayOrder: tools.length + 1,
      });
    } catch (e) {
      addToast(t('toast.toolRecordImportFailed', { msg: (e as Error).message }), 'error');
    }
  };

  /** 拖拽结束：仅在同一分组内重排（各组用独立的 SortableContext），随后持久化 */
  const onDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const fromId = active.id as string;
    const toId = over.id as string;

    /** 在指定分组内搬移并持久化 displayOrder（0..n-1） */
    const apply = async (group: ToolRecord[], setter: React.Dispatch<React.SetStateAction<ToolRecord[]>>): Promise<boolean> => {
      const from = group.findIndex((x) => x.name === fromId);
      const to = group.findIndex((x) => x.name === toId);
      if (from < 0 || to < 0) return false;
      const next = arrayMove(group, from, to);
      setter(next);
      try {
        // 必须先等所有写入落库再 refresh：持久化层是远程 SQLite（每次 update
        // 还要先取写锁），立即 refresh 会读到旧顺序，再用 store 的旧数据把刚
        // 拖好的界面覆盖回去，表现就是松手后弹回原位。
        await Promise.all(next.map((item, index) => (
          item.id == null ? Promise.resolve() : db.tools.update(item.id, { displayOrder: index })
        )));
      } catch (error) {
        addToast(t('toast.toolRecordOrderFailed', { msg: (error as Error).message }), 'error');
      } finally {
        // 失败时也刷新：让界面回到数据库里的真实顺序，而不是停留在乐观结果。
        await refresh();
      }
      return true;
    };

    void (async () => {
      if (await apply(custom, setCustom)) return;
      if (builtin.some((x) => x.name === fromId)) await apply(builtin, setBuiltin);
    })();
  };

  const groupConfig: { key: 'builtin' | 'custom'; labelKey: string; items: ToolRecord[]; setter: React.Dispatch<React.SetStateAction<ToolRecord[]>> }[] = [
    { key: 'custom', labelKey: 'workshop.toolRecordGroupCustom', items: custom, setter: setCustom },
    { key: 'builtin', labelKey: 'workshop.toolRecordGroupBuiltin', items: builtin, setter: setBuiltin },
  ];

  const renderRow = (tt: ToolRecord) => {
    let desc = '';
    try {
      desc = (JSON.parse(tt.jsonContent) as { function?: { description?: string } }).function?.description ?? '';
    } catch { /* ignore */ }
    let impl = 'native';
    if (tt.executionJson) {
      try {
        impl = (JSON.parse(tt.executionJson) as { type?: string }).type ?? 'invalid';
      } catch { impl = 'invalid'; }
    }
    return (
      <ToolRecordSortItem
        key={tt.name}
        tool={tt}
        desc={desc}
        impl={impl}
        onDetail={() => setDetail(tt)}
        onShare={() => void share(createTavernHarnessToolRecordFile(tt), exportFileName(tt.name, 'tool'), tt.name)}
        onDelete={() => setPendingDelete(tt)}
      />
    );
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {groupConfig.map((g) => (
        <div key={g.key} style={{ display: 'flex', flexDirection: 'column' }}>
          {g.key === 'custom' && (
            <div className="workshop-section-actions-row">
              <div className="workshop-section-actions">
                <button data-manual-three-target="import-tool" className="btn btn-primary btn-sm" onClick={() => setShowImportDialog(true)} title={t('workshop.importToolRecordTip')}>
                  <Icon name="import" size={12} /> {t('workshop.importToolRecord')}
                </button>
              </div>
            </div>
          )}
          <div className="workshop-section-toolbar">
            <span
              className="group-label"
              data-manual-three-target={g.key === 'custom' ? 'custom-tools' : 'builtin-tools'}
            >
              {t(g.labelKey, { n: g.items.length })}
            </span>
          </div>
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
            <SortableContext items={g.items.map((x) => x.name)} strategy={verticalListSortingStrategy}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {g.items.map(renderRow)}
              </div>
            </SortableContext>
          </DndContext>
        </div>
      ))}
      {showImportDialog && (
        <ImportFileDialog
          title={t('workshop.importToolRecord')}
          description={t('workshop.importToolDialogDescription')}
          accept="application/json,.json"
          onClose={() => setShowImportDialog(false)}
          onSelect={(file) => void importToolRecord(file)}
        />
      )}
      {detail && <ToolRecordDetailModal tool={detail} onClose={() => setDetail(null)} />}
      {importDraft && <ToolRecordDetailModal tool={importDraft} onClose={() => setImportDraft(null)} />}
      {pendingDelete && (
        <DeleteConfirmDialog
          title={t('workshop.deleteToolRecordTitle')}
          itemName={pendingDelete.name}
          onCancel={() => setPendingDelete(null)}
          onConfirm={() => deleteTool(pendingDelete)}
        />
      )}
    </div>
  );
}

/** 单个工具卡片：复用 .list-item 样式，整卡可拖拽排序（无手柄） */
function ToolRecordSortItem({
  tool,
  desc,
  impl,
  onDetail,
  onShare,
  onDelete,
}: {
  tool: ToolRecord;
  desc: string;
  impl: string;
  onDetail: () => void;
  onShare: () => void;
  onDelete: () => void;
}) {
  const t = useT();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: tool.name });
  const style: React.CSSProperties = {
    transform: CSS.Translate.toString(transform),
    transition,
    zIndex: isDragging ? 10 : undefined,
    opacity: isDragging ? 0.85 : undefined,
  };
  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`list-item sortable-tool ${isDragging ? 'dragging' : ''}`}
      data-manual-three-target={tool.name === 'memory' ? 'memory' : tool.name === 'roll_dice' ? 'roll-dice' : undefined}
      {...attributes}
      {...listeners}
    >
      <div className="tool-record-card-header">
        <div className="skill-title-row">
          <span className="l-title tool-record-name">{tool.name}</span>
          {tool.isBuiltIn
            ? <span className="tag">{t('common.builtin')}</span>
            : toolOrigin(tool) === 'imported' && <span className="tag">{t('common.imported')}</span>}
        </div>
      </div>
      <div className="tool-record-card-body">
        <div className="skill-field-label">{t('workshop.toolDescription')}</div>
        <div className="skill-description tool-record-description">{desc}</div>
        {tool.isBuiltIn && impl !== 'native' && <div className="tool-implementation-type">{t('workshop.implType', { t: impl })}</div>}
      </div>
      <div className="tool-record-card-footer">
        <div className="tool-item-actions">
          <button className="btn btn-sm" onClick={(e) => { e.stopPropagation(); onDetail(); }} title={t('workshop.browseEdit')}>
            <Icon name="settings" size={12} /> {t('workshop.browseEdit')}
          </button>
          <button className="btn btn-sm" onClick={(e) => { e.stopPropagation(); onShare(); }} title={t('workshop.shareToolRecordTip')}>
            <Icon name="share" size={12} />
          </button>
          <button className="btn btn-sm btn-danger" onClick={(e) => { e.stopPropagation(); onDelete(); }} disabled={tool.isBuiltIn}>
            <Icon name="trash" size={12} />
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------------- 工具详情 ----------------

function ToolRecordDetailModal({ tool, onClose }: { tool: ToolRecord; onClose: () => void }) {
  const t = useT();
  const refreshTools = useStore((s) => s.refreshTools);
  const addToast = useStore((s) => s.addToast);
  const editable = !tool.isBuiltIn;
  /** 导入草稿没有数据库 id；保存时按新增工具处理。 */
  const isImport = tool.id == null;
  let parsed: { function?: { name?: string; description?: string; parameters?: unknown } } | null = null;
  try {
    parsed = JSON.parse(tool.jsonContent) as { function?: { name?: string; description?: string; parameters?: unknown } };
  } catch { /* 保持 null */ }
  let exec: unknown = null;
  let execType = 'native';
  if (tool.executionJson) {
    try {
      exec = JSON.parse(tool.executionJson);
      execType = (exec as { type?: string }).type ?? 'unknown';
    } catch { exec = null; execType = 'invalid'; }
  }

  const initialParameters = parsed?.function?.parameters ?? { type: 'object', properties: {} };
  const [name, setName] = useState(parsed?.function?.name ?? tool.name);
  const [description, setDescription] = useState(parsed?.function?.description ?? '');
  const [parametersText, setParametersText] = useState(() => JSON.stringify(initialParameters, null, 2));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [nameConflict, setNameConflict] = useState(false);

  // 导入时实时检查重名：必须改名后才能保存（保存时仍会再查一次，避免竞态）。
  useEffect(() => {
    if (!isImport) {
      setNameConflict(false);
      return;
    }
    let cancelled = false;
    const trimmed = name.trim();
    if (!trimmed) {
      setNameConflict(false);
      return;
    }
    void db.tools.where('name').equals(trimmed).first().then((existing) => {
      if (!cancelled) setNameConflict(Boolean(existing));
    }).catch(() => {
      if (!cancelled) setNameConflict(false);
    });
    return () => { cancelled = true; };
  }, [name, isImport]);

  const schema = useMemo(() => {
    try {
      const value: unknown = JSON.parse(parametersText);
      if (!value || Array.isArray(value) || typeof value !== 'object' || (value as { type?: unknown }).type !== 'object') return { error: t('workshop.toolSchemaObject') };
      return { value: value as Record<string, unknown> };
    } catch {
      return { error: t('workshop.toolSchemaJson') };
    }
  }, [parametersText, t]);
  const rawJson = schema.value
    ? JSON.stringify({ type: 'function', function: { name, description, parameters: schema.value } }, null, 2)
    : null;

  const save = async () => {
    if (!schema.value) {
      setError(schema.error ?? t('workshop.toolSchemaJson'));
      return;
    }
    if (!/^[a-z][a-z0-9_]{2,39}$/.test(name)) {
      setError(t('workshop.toolRecordNameInvalid'));
      return;
    }
    if (description.length > 500) {
      setError(t('workshop.toolDescriptionLong'));
      return;
    }
    if (isImport && nameConflict) {
      setError(t('workshop.toolRecordNameExists'));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const existing = await db.tools.where('name').equals(name).first();
      if (existing && existing.id !== tool.id) {
        setError(t('workshop.toolRecordNameExists'));
        return;
      }
      const updated = { ...tool, name, jsonContent: rawJson! };
      if (isImport) {
        const { id: _id, ...rest } = updated;
        void _id;
        await db.tools.add({
          ...rest,
          isBuiltIn: false,
          origin: 'imported',
          createdAt: Date.now(),
          displayOrder: (await db.tools.count()) + 1,
        });
        await refreshTools();
        addToast(t('toast.toolRecordImported', { name }));
        onClose();
        return;
      }
      await db.transaction('rw', db.tools, db.npcs, async () => {
        await db.tools.put(updated);
        if (name !== tool.name) {
          const npcs = await db.npcs.toArray();
          await Promise.all(npcs
            .filter((npc) => npc.enabledToolNames.includes(tool.name))
            .map((npc) => db.npcs.update(npc.id!, {
              enabledToolNames: npc.enabledToolNames.map((toolName) => toolName === tool.name ? name : toolName),
            })));
        }
      });
      await refreshTools();
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal onClose={onClose}>
      <div className="modal-head">
        <span className="typo-dialog-title">
          {isImport ? t('workshop.importToolRecordTitle') : t('workshop.toolRecordDetails')}
          {!tool.isBuiltIn && execType !== 'native' && <span className="tag" style={{ marginLeft: 8 }}>{execType}</span>}
        </span>
        <button className="icon-btn" onClick={onClose}><Icon name="x" /></button>
      </div>
      <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="field">
          <label>{t('workshop.toolRecordName')}</label>
          {editable ? (
            <>
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
              {isImport && nameConflict && <div className="field-hint text-danger">{t('workshop.toolRecordNameExists')}</div>}
            </>
          ) : <div className="tool-detail-text">{name}</div>}
        </div>
        <div className="field">
          <label>{t('workshop.toolDescription')}</label>
          {editable ? <textarea className="textarea tool-detail-textarea" value={description} maxLength={500} wrap="soft" onChange={(e) => setDescription(e.target.value)} /> : <div className="tool-detail-text">{description || '—'}</div>}
        </div>
        <div className="field">
          <label>{t('workshop.toolParameters')}</label>
          {editable ? <textarea className="textarea mono tool-detail-textarea" value={parametersText} wrap="soft" spellCheck={false} onChange={(e) => setParametersText(e.target.value)} /> : parametersText ? <pre className="tool-detail-json">{parametersText}</pre> : <div className="tool-detail-text text-muted">{t('workshop.toolNoParams')}</div>}
        </div>
        <div className="field">
          <label>{t('workshop.toolExecution')}</label>
          {exec ? <pre className="tool-detail-json">{JSON.stringify(exec, null, 2)}</pre> : <div className="tool-detail-text text-muted">{t('workshop.toolNoExecution')}</div>}
        </div>
        <div className="field">
          <label>{t('workshop.toolRawJson')}</label>
          <pre className={`tool-detail-json${rawJson ? '' : ' err'}`}>{rawJson ?? schema.error}</pre>
        </div>
        {error && <div className="field-hint text-danger">{error}</div>}
      </div>
      <div className="modal-foot">
        <button className="btn" onClick={onClose}>{t('common.cancel')}</button>
        <button
          className="btn btn-primary"
          disabled={!editable || saving || (isImport && nameConflict)}
          onClick={() => void save()}
        >
          {isImport ? t('workshop.importToolRecordAction') : t('common.save')}
        </button>
      </div>
    </Modal>
  );
}
