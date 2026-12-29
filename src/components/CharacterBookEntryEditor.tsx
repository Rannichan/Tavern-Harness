import { memo, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Icon } from './shared';
import { DeleteConfirmDialog } from './DeleteConfirmDialog';
import { useT } from '../core/i18n';
import { characterBookEntryStats } from '../core/characterBook';
import { textPreview } from '../core/textPreview';
import {
  characterBookEntryCaseSensitive,
  characterBookEntryConstant,
  characterBookEntryEnabled,
  characterBookEntryKeywords,
  characterBookEntryOrder,
  characterBookEntryOrderField,
  characterBookEntrySecondaryKeywords,
  characterBookEntrySelective,
  characterBookEntrySelectiveLogic,
  characterBookEntrySelectiveLogicField,
  characterBookEntryTitle,
  characterBookEntryTitleField,
  characterBookKeywordField,
  characterBookSecondaryKeywordField,
  isCharacterBookRecord,
  parseCharacterBookDocument,
  patchCharacterBookEntry,
  prependCharacterBookEntry,
  removeCharacterBookEntry,
  setCharacterBookEntriesEnabled,
  splitKeywordText,
  type CharacterBookRecord,
} from '../core/characterBookDocument';

interface CharacterBookEntryEditorProps {
  value: string;
  onChange?: (value: string) => void;
  readOnly?: boolean;
  /** 无法逐条展示（JSON 语法错误 / 格式不受支持）时，一键切回专业模式 */
  onSwitchToPro?: () => void;
}

/** 首屏同步渲染的条目数；其余条目在接近视口时再挂载。 */
const INITIAL_VISIBLE_ENTRIES = 6;
/** 条目卡片提前挂载的缓冲距离（px）。 */
const ENTRY_HYDRATION_MARGIN = '600px 0px';
/** 非正常状态共用的空列表，避免每次渲染生成新数组导致依赖失效。 */
const EMPTY_ENTRIES: CharacterBookRecord[] = [];

/**
 * 知识库「普通模式」：把 Character Book 的 entries 逐条解析成卡片，
 * 支持修改标题 / 关键词 / 内容 / 常驻，以及单独启用或停用任意条目。
 * 其余未知字段与顶层召回参数会原样保留。
 */
export default function CharacterBookEntryEditor({
  value,
  onChange,
  readOnly = false,
  onSwitchToPro,
}: CharacterBookEntryEditorProps) {
  const t = useT();
  const parsed = useMemo(() => parseCharacterBookDocument(value), [value]);
  const stats = useMemo(() => characterBookEntryStats(value), [value]);
  const writable = !readOnly && Boolean(onChange);
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set());
  // 删除条目后递增，强制重建卡片（清掉关键词 / 数字输入框的本地草稿）
  const [revision, setRevision] = useState(0);
  const [pendingDelete, setPendingDelete] = useState<{ index: number; title: string } | null>(null);
  // 虚拟化的条目列表以这个元素作为滚动视口
  const scrollRef = useRef<HTMLDivElement>(null);

  const entries = parsed.status === 'ok' ? parsed.entries : EMPTY_ENTRIES;
  const validEntries = useMemo(() => entries
    .map((entry, index) => ({ entry, index }))
    .filter((item): item is { entry: CharacterBookRecord; index: number } => isCharacterBookRecord(item.entry)), [entries]);
  const description = (
    <p className="kb-toolbar-desc">
      {t('workshop.wbKnowledgeMeta', { enabled: stats.enabled, total: stats.total })}
    </p>
  );

  useEffect(() => {
    setExpanded((previous) => {
      const next = new Set([...previous].filter((index) => isCharacterBookRecord(entries[index])));
      return next.size === previous.size ? previous : next;
    });
  }, [entries]);

  const handleAdd = () => {
    if (!writable) return;
    const next = prependCharacterBookEntry(value);
    if (next == null) return;
    onChange?.(next);
    // 新条目插在最前面，原有条目的下标整体后移一位。
    setExpanded((previous) => {
      const next = new Set<number>();
      for (const index of previous) next.add(index + 1);
      next.add(0);
      return next;
    });
    setRevision((current) => current + 1);
    scrollRef.current?.scrollTo({ top: 0 });
  };

  const handlePatch = useCallback((index: number, patch: CharacterBookRecord) => {
    if (!writable) return;
    const next = patchCharacterBookEntry(value, index, patch);
    if (next != null) onChange?.(next);
  }, [writable, value, onChange]);

  const handleDelete = (index: number) => {
    if (!writable) return;
    const next = removeCharacterBookEntry(value, index);
    if (next == null) return;
    onChange?.(next);
    setExpanded(new Set());
    setRevision((current) => current + 1);
  };

  const handleBulkEnabled = (enabled: boolean) => {
    if (!writable) return;
    const next = setCharacterBookEntriesEnabled(value, enabled);
    if (next != null) onChange?.(next);
  };

  const toggleEntry = useCallback((index: number) => {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }, []);

  const requestDelete = useCallback((index: number, ordinal: number) => {
    const entry = entries[index];
    if (!isCharacterBookRecord(entry)) return;
    setPendingDelete({
      index,
      title: characterBookEntryTitle(entry, t('workshop.knowledgeEntryFallbackTitle', { n: ordinal })),
    });
  }, [entries, t]);

  if (parsed.status === 'empty') {
    return (
      <>
        <div className="kb-toolbar">{description}</div>
        <div className="character-book-entry-editor is-empty">
          <div className="kb-empty">
            <div className="kb-empty-icon" aria-hidden="true">📚</div>
            <div className="kb-empty-title">{t('workshop.knowledgeFriendlyEmptyTitle')}</div>
            <p className="kb-empty-hint">{t('workshop.knowledgeFriendlyEmptyHint')}</p>
            <div className="kb-empty-actions">
              {writable && (
                <button type="button" className="btn btn-primary btn-sm" onClick={handleAdd}>
                  <Icon name="plus" size={12} /> {t('workshop.knowledgeAddEntry')}
                </button>
              )}
              {onSwitchToPro && (
                <button type="button" className="btn btn-ghost btn-sm" onClick={onSwitchToPro}>
                  {t('workshop.knowledgeSwitchToPro')}
                </button>
              )}
            </div>
          </div>
        </div>
      </>
    );
  }

  if (parsed.status === 'invalid') {
    return (
      <div className="character-book-entry-editor">
        <div className="kb-notice kb-notice-error">
          <strong>{t('workshop.knowledgeInvalidJsonTitle')}</strong>
          <p>{t('workshop.knowledgeInvalidJsonHint', { line: parsed.line })}</p>
          {onSwitchToPro && (
            <button type="button" className="btn btn-sm" onClick={onSwitchToPro}>
              {t('workshop.knowledgeSwitchToPro')}
            </button>
          )}
        </div>
      </div>
    );
  }

  if (parsed.status === 'unsupported') {
    return (
      <div className="character-book-entry-editor">
        <div className="kb-notice kb-notice-error">
          <strong>{t('workshop.knowledgeUnsupportedTitle')}</strong>
          <p>{t('workshop.knowledgeUnsupportedHint')}</p>
          {onSwitchToPro && (
            <button type="button" className="btn btn-sm" onClick={onSwitchToPro}>
              {t('workshop.knowledgeSwitchToPro')}
            </button>
          )}
        </div>
      </div>
    );
  }

  const invalidEntryCount = entries.length - validEntries.length;

  return (
    <>
      <div className="kb-toolbar">
        {description}
        <div className="kb-toolbar-actions">
          {writable && (
            <button type="button" className="session-new-btn" onClick={handleAdd}>
              <Icon name="plus" size={13} /> {t('workshop.knowledgeAddEntry')}
            </button>
          )}
          {writable && stats.total > 0 && (
            <>
              <button type="button" className="session-new-btn" onClick={() => handleBulkEnabled(true)}>
                {t('workshop.knowledgeEnableAll')}
              </button>
              <button type="button" className="session-new-btn" onClick={() => handleBulkEnabled(false)}>
                {t('workshop.knowledgeDisableAll')}
              </button>
            </>
          )}
        </div>
      </div>

      <div className="character-book-entry-editor is-flush" ref={scrollRef}>
        {invalidEntryCount > 0 && (
          <div className="kb-notice kb-notice-warning">
            <span>{t('workshop.knowledgeInvalidEntries', { n: invalidEntryCount })}</span>
            {onSwitchToPro && (
              <button type="button" className="btn btn-sm btn-ghost" onClick={onSwitchToPro}>
                {t('workshop.knowledgeSwitchToPro')}
              </button>
            )}
          </div>
        )}

        {validEntries.length === 0 ? (
          <div className="kb-empty kb-empty-inline">
            <div className="kb-empty-title">{t('workshop.knowledgeFriendlyEmptyTitle')}</div>
            <p className="kb-empty-hint">{t('workshop.knowledgeFriendlyEmptyHint')}</p>
            {writable && (
              <div className="kb-empty-actions">
                <button type="button" className="btn btn-primary btn-sm" onClick={handleAdd}>
                  <Icon name="plus" size={12} /> {t('workshop.knowledgeAddEntry')}
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="kb-entry-list">
            {validEntries.map(({ entry, index }, ordinal) => (
              <EntryRow
                key={`${revision}-${index}`}
                index={index}
                entry={entry}
                ordinal={ordinal + 1}
                expanded={expanded.has(index)}
                writable={writable}
                scrollRef={scrollRef}
                onToggle={toggleEntry}
                onPatch={handlePatch}
                onDelete={requestDelete}
              />
            ))}
          </div>
        )}

        {pendingDelete && (
          <DeleteConfirmDialog
            title={t('workshop.knowledgeDeleteEntry')}
            itemName={pendingDelete.title}
            showOverlay={false}
            onCancel={() => setPendingDelete(null)}
            onConfirm={() => handleDelete(pendingDelete.index)}
          />
        )}
      </div>
    </>
  );
}

/**
 * 先渲染占位块，条目滚到视口附近后再挂载真正的卡片。
 * 大知识库首次打开 / 首次切到知识库标签时，避免一次创建几百张卡片造成卡顿。
 */
const EntryRow = memo(function EntryRow({
  index,
  entry,
  ordinal,
  expanded,
  writable,
  scrollRef,
  onToggle,
  onPatch,
  onDelete,
}: {
  index: number;
  entry: CharacterBookRecord;
  ordinal: number;
  expanded: boolean;
  writable: boolean;
  scrollRef: RefObject<HTMLDivElement>;
  onToggle: (index: number) => void;
  onPatch: (index: number, patch: CharacterBookRecord) => void;
  onDelete: (index: number, ordinal: number) => void;
}) {
  const [shown, setShown] = useState(index < INITIAL_VISIBLE_ENTRIES);
  const rowRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (shown) return;
    const row = rowRef.current;
    if (!row) return;
    if (typeof IntersectionObserver === 'undefined') {
      setShown(true);
      return;
    }
    const observer = new IntersectionObserver((observed) => {
      if (!observed.some((item) => item.isIntersecting)) return;
      setShown(true);
      observer.disconnect();
    }, { root: scrollRef.current, rootMargin: ENTRY_HYDRATION_MARGIN });
    observer.observe(row);
    return () => observer.disconnect();
  }, [shown, scrollRef]);

  return (
    <div ref={rowRef} className="kb-entry-row" data-entry-index={index}>
      {shown ? (
        <EntryCard
          index={index}
          entry={entry}
          ordinal={ordinal}
          expanded={expanded}
          writable={writable}
          onToggle={onToggle}
          onPatch={onPatch}
          onDelete={onDelete}
        />
      ) : (
        <div className="kb-entry-placeholder" aria-hidden="true" />
      )}
    </div>
  );
});

const EntryCard = memo(function EntryCard({
  index,
  entry,
  ordinal,
  expanded,
  writable,
  onToggle,
  onPatch,
  onDelete,
}: {
  index: number;
  entry: CharacterBookRecord;
  ordinal: number;
  expanded: boolean;
  writable: boolean;
  onToggle: (index: number) => void;
  onPatch: (index: number, patch: CharacterBookRecord) => void;
  onDelete: (index: number, ordinal: number) => void;
}) {
  const t = useT();
  const enabled = characterBookEntryEnabled(entry);
  const constant = characterBookEntryConstant(entry);
  const titleField = characterBookEntryTitleField(entry);
  const titleValue = typeof entry[titleField] === 'string' ? entry[titleField] as string : '';
  const title = characterBookEntryTitle(entry, t('workshop.knowledgeEntryFallbackTitle', { n: ordinal }));
  const keywords = characterBookEntryKeywords(entry);
  const keywordField = characterBookKeywordField(entry);
  const content = typeof entry.content === 'string' ? entry.content : '';
  const secondaryKeywords = characterBookEntrySecondaryKeywords(entry);
  const secondaryField = characterBookSecondaryKeywordField(entry);
  const selective = characterBookEntrySelective(entry);
  const selectiveLogic = characterBookEntrySelectiveLogic(entry);
  const selectiveLogicField = characterBookEntrySelectiveLogicField(entry);
  const caseSensitive = characterBookEntryCaseSensitive(entry);
  const order = characterBookEntryOrder(entry);
  const orderField = characterBookEntryOrderField(entry);

  return (
    <article className={`kb-entry-card${enabled ? '' : ' is-disabled'}${expanded ? ' is-expanded' : ''}`}>
      <div className="kb-entry-head">
        <button
          type="button"
          className="kb-entry-toggle"
          aria-expanded={expanded}
          title={expanded ? t('workshop.knowledgeCollapseEntry') : t('workshop.knowledgeExpandEntry')}
          onClick={() => onToggle(index)}
        >
          <span className="kb-entry-number">#{ordinal}</span>
          <span className="kb-entry-title">{title}</span>
          {constant && <span className="tag kb-entry-tag">{t('workshop.knowledgeConstantBadge')}</span>}
          <span className="app-caret kb-entry-arrow" aria-hidden="true" />
        </button>
        <div className="kb-entry-state">
          <span className="kb-entry-state-text">
            {enabled ? t('workshop.knowledgeEntryEnabled') : t('workshop.knowledgeEntryDisabled')}
          </span>
          <label
            className="switch"
            title={enabled ? t('workshop.knowledgeDisableEntry') : t('workshop.knowledgeEnableEntry')}
          >
            <input
              type="checkbox"
              checked={enabled}
              disabled={!writable}
              onChange={(event) => onPatch(index, { enabled: event.target.checked })}
              aria-label={`${enabled ? t('workshop.knowledgeDisableEntry') : t('workshop.knowledgeEnableEntry')}: ${title}`}
            />
            <span className="switch-slider" />
          </label>
        </div>
      </div>

      {!expanded && (
        <div className="kb-entry-summary">
          <div className="kb-entry-summary-group">
            <span className="kb-entry-field-label">{t('workshop.knowledgeEntryKeywords')}</span>
            <div className="kb-entry-keywords">
              {keywords.length > 0 ? keywords.map((keyword, keywordIndex) => (
                <span key={`${keywordIndex}-${keyword}`} className="kb-keyword-chip">{keyword}</span>
              )) : (
                <span className="kb-muted">{t('workshop.knowledgeNoKeywords')}</span>
              )}
            </div>
          </div>
          <div className="kb-entry-summary-group">
            <span className="kb-entry-field-label">{t('workshop.knowledgeEntryContent')}</span>
            <div className="kb-entry-preview">
              {content.trim() ? textPreview(content, 140) : t('workshop.knowledgeEmptyContent')}
            </div>
          </div>
        </div>
      )}

      {expanded && (
        <div className="kb-entry-fields">
          <div className="field">
            <label>{t('workshop.knowledgeEntryTitle')}</label>
            <input
              className="input"
              value={titleValue}
              readOnly={!writable}
              placeholder={t('workshop.knowledgeEntryTitlePh')}
              onChange={(event) => onPatch(index, { [titleField]: event.target.value })}
            />
          </div>

          <div className="field">
            <label>{t('workshop.knowledgeEntryKeywords')}</label>
            <DraftInput
              value={keywords.join(', ')}
              readOnly={!writable}
              ariaLabel={t('workshop.knowledgeEntryKeywords')}
              placeholder={t('workshop.knowledgeEntryKeywordsPh')}
              onCommit={(text) => onPatch(index, { [keywordField]: splitKeywordText(text) })}
            />
            <div className="field-hint">{t('workshop.knowledgeEntryKeywordsHint')}</div>
          </div>

          <div className="field">
            <label>{t('workshop.knowledgeEntryContent')}</label>
            <textarea
              className="textarea kb-entry-content"
              rows={6}
              value={content}
              readOnly={!writable}
              placeholder={t('workshop.knowledgeEntryContentPh')}
              onChange={(event) => onPatch(index, { content: event.target.value })}
            />
          </div>

          <div>
            <label className="check kb-entry-constant">
              <input
                type="checkbox"
                checked={constant}
                disabled={!writable}
                onChange={(event) => onPatch(index, { constant: event.target.checked })}
              />
              <span>{t('workshop.knowledgeEntryConstant')}</span>
            </label>
            <div className="field-hint">{t('workshop.knowledgeEntryConstantHint')}</div>
          </div>

          <details className="kb-entry-advanced">
            <summary className="kb-entry-advanced-summary">
              <span>{t('workshop.knowledgeEntryAdvanced')}</span>
              <span className="kb-entry-chevron kb-entry-advanced-chevron" aria-hidden="true">
                <span className="app-caret kb-entry-arrow" />
              </span>
            </summary>
            <div className="kb-entry-advanced-body">
              <div className="field">
                <label>{t('workshop.knowledgeEntrySecondaryKeywords')}</label>
                <DraftInput
                  value={secondaryKeywords.join(', ')}
                  readOnly={!writable}
                  ariaLabel={t('workshop.knowledgeEntrySecondaryKeywords')}
                  placeholder={t('workshop.knowledgeEntrySecondaryKeywordsPh')}
                  onCommit={(text) => onPatch(index, { [secondaryField]: splitKeywordText(text) })}
                />
              </div>

              <label className="check">
                <input
                  type="checkbox"
                  checked={selective}
                  disabled={!writable}
                  onChange={(event) => onPatch(index, { selective: event.target.checked })}
                />
                <span>{t('workshop.knowledgeEntrySelective')}</span>
              </label>

              <div className="field">
                <label>{t('workshop.knowledgeEntrySelectiveLogic')}</label>
                <select
                  className="select"
                  aria-label={t('workshop.knowledgeEntrySelectiveLogic')}
                  value={selectiveLogic}
                  disabled={!writable || !selective}
                  onChange={(event) => onPatch(index, { [selectiveLogicField]: Number(event.target.value) })}
                >
                  <option value={0}>{t('workshop.knowledgeLogicAny')}</option>
                  <option value={1}>{t('workshop.knowledgeLogicNotAll')}</option>
                  <option value={2}>{t('workshop.knowledgeLogicNotAny')}</option>
                  <option value={3}>{t('workshop.knowledgeLogicAll')}</option>
                </select>
              </div>

              <label className="check">
                <input
                  type="checkbox"
                  checked={caseSensitive}
                  disabled={!writable}
                  onChange={(event) => onPatch(index, { case_sensitive: event.target.checked })}
                />
                <span>{t('workshop.knowledgeEntryCaseSensitive')}</span>
              </label>

              <div className="field">
                <label>{t('workshop.knowledgeEntryOrder')}</label>
                <DraftInput
                  numeric
                  value={String(order)}
                  readOnly={!writable}
                  ariaLabel={t('workshop.knowledgeEntryOrder')}
                  onCommit={(text) => {
                    if (text.trim() === '') return;
                    const numeric = Number(text);
                    if (!Number.isFinite(numeric)) return;
                    onPatch(index, { [orderField]: numeric });
                  }}
                />
                <div className="field-hint">{t('workshop.knowledgeEntryOrderHint')}</div>
              </div>
            </div>
          </details>
        </div>
      )}

      <div className="kb-entry-footer">
        <span className="kb-entry-footer-summary">
          {t('workshop.knowledgeEntryMeta', { keywords: keywords.length, chars: content.length })}
        </span>
        {writable && (
          <div className="kb-entry-actions">
            <button
              type="button"
              className="btn btn-sm btn-danger kb-entry-delete"
              onClick={() => onDelete(index, ordinal)}
              title={t('workshop.knowledgeDeleteEntry')}
              aria-label={t('workshop.knowledgeDeleteEntry')}
            >
              <Icon name="trash" size={12} />
            </button>
          </div>
        )}
      </div>
    </article>
  );
});

/**
 * 带本地草稿的输入框：用于关键词 / 数字这类「正在输入、还没来得及形成合法值」的字段。
 * 聚焦期间不让外部规范化打断输入，失焦后再对齐到序列化后的值。
 */
function DraftInput({
  value,
  onCommit,
  readOnly = false,
  placeholder,
  className,
  ariaLabel,
  numeric = false,
}: {
  value: string;
  onCommit: (text: string) => void;
  readOnly?: boolean;
  placeholder?: string;
  className?: string;
  ariaLabel?: string;
  numeric?: boolean;
}) {
  const [draft, setDraft] = useState(value);
  const focusedRef = useRef(false);

  useEffect(() => {
    if (!focusedRef.current) setDraft(value);
  }, [value]);

  return (
    <input
      type={numeric ? 'number' : 'text'}
      className={`input${className ? ` ${className}` : ''}`}
      value={draft}
      readOnly={readOnly}
      placeholder={placeholder}
      aria-label={ariaLabel}
      onFocus={() => {
        focusedRef.current = true;
      }}
      onBlur={() => {
        focusedRef.current = false;
        setDraft(value);
      }}
      onChange={(event) => {
        const text = event.target.value;
        setDraft(text);
        onCommit(text);
      }}
    />
  );
}
