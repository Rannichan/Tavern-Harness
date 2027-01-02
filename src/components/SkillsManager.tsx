import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import type { SkillRecord } from '../types/models';
import {
  inspectSkillPackageSource,
  installInspectedSkill,
  listInstalledSkills,
  uninstallSkill,
  updateInstalledSkill,
} from '../core/skills';
import { availableSkillShortcuts } from '../core/turnLoop';
import { estimateTokensFromChars } from '../core/stats';
import { useStore } from '../store/store';
import { mountSkillWorkspaceEverywhere, unmountSkillWorkspaceEverywhere } from '../core/tools/generatedToolExecutor';
import {
  folderSkillPackageInputs,
  packageSourceFiles,
  skillZipFromSelection,
  zipSkillPackageInputs,
  type SkillPackageInput,
} from '../core/skills/skillPackageImport';
import { useT } from '../core/i18n';
import { DeleteConfirmDialog } from './DeleteConfirmDialog';
import { Icon, Modal } from './shared';

type Inspection = Awaited<ReturnType<typeof inspectSkillPackageSource>>;

export function SkillsManager({ active = true }: { active?: boolean }) {
  const t = useT();
  const addToast = useStore((state) => state.addToast);
  const [skills, setSkills] = useState<SkillRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyName, setBusyName] = useState<string | null>(null);
  const [showFileChooser, setShowFileChooser] = useState(false);
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const [details, setDetails] = useState<SkillRecord | null>(null);
  const [pendingDelete, setPendingDelete] = useState<SkillRecord | null>(null);
  const shortcutByQualifiedName = useMemo(
    () => new Map(availableSkillShortcuts(skills).map((shortcut) => [shortcut.qualifiedName, shortcut.command])),
    [skills],
  );

  const refresh = useCallback(async () => {
    try {
      setSkills(await listInstalledSkills());
    } catch (error) {
      addToast(t('workshop.skillsLoadFailed', { msg: (error as Error).message }), 'error');
    } finally {
      setLoading(false);
    }
  }, [addToast, t]);

  useEffect(() => {
    if (!active) return;
    void refresh();
  }, [active, refresh]);

  const inspectFiles = async (files: File[]) => {
    setBusyName('inspect');
    try {
      let inputs: SkillPackageInput[];
      const zipFile = skillZipFromSelection(files);
      if (zipFile) {
        try {
          inputs = await zipSkillPackageInputs(zipFile);
        } catch (error) {
          addToast(t('workshop.skillZipFailed', { msg: (error as Error).message }), 'error');
          return;
        }
      } else {
        inputs = folderSkillPackageInputs(files);
      }
      setInspection(await inspectSkillPackageSource(await packageSourceFiles(inputs)));
    } catch (error) {
      addToast(t('workshop.skillInspectFailed', { msg: (error as Error).message }), 'error');
    } finally {
      setBusyName(null);
    }
  };

  const install = async () => {
    if (!inspection) return;
    setBusyName(inspection.qualifiedName);
    try {
      const installed = await installInspectedSkill(inspection);
      await mountSkillWorkspaceEverywhere(installed.installPath);
      setInspection(null);
      await refresh();
      addToast(t('workshop.skillInstalled', { name: installed.displayName }));
    } catch (error) {
      addToast(t('workshop.skillInstallFailed', { msg: (error as Error).message }), 'error');
    } finally {
      setBusyName(null);
    }
  };

  const updateDiscovery = async (skill: SkillRecord, automaticallyDiscoverable: boolean) => {
    setBusyName(skill.qualifiedName);
    try {
      await updateInstalledSkill(skill.qualifiedName, { activationMode: automaticallyDiscoverable ? 'auto' : 'manual' });
      await refresh();
    } catch (error) {
      addToast(t('workshop.skillUpdateFailed', { msg: (error as Error).message }), 'error');
    } finally {
      setBusyName(null);
    }
  };

  return (
    <div className="skills-manager">
      <div className="workshop-section-actions-row">
        <div className="workshop-section-actions">
          <button className="btn btn-primary btn-sm" onClick={() => setShowFileChooser(true)} disabled={busyName != null}>
            <Icon name="plus" size={13} /> {t('workshop.installSkill')}
          </button>
        </div>
      </div>
      <div className="workshop-section-toolbar">
        <div className="group-label">{t('workshop.skillsInstalled', { n: skills.length })}</div>
      </div>
      <div className="skills-hint">{t('workshop.skillsHint')}</div>
      {loading ? (
        <div className="empty-state">{t('workshop.skillsLoading')}</div>
      ) : skills.length === 0 ? (
        <div className="empty-state">{t('workshop.skillsEmpty')}</div>
      ) : (
        <div className="skills-list">
          {skills.map((skill) => {
            const busy = busyName === skill.qualifiedName;
            const unavailable = Boolean(skill.unavailableReason) || !skill.enabled || skill.activationMode === 'disabled';
            const automaticallyDiscoverable = !unavailable && skill.activationMode === 'auto';
            const manualCommand = shortcutByQualifiedName.get(skill.qualifiedName) ?? `/${skill.qualifiedName}`;
            const estimatedTokens = skill.estimatedTokens ?? (skill.instructionChars != null ? estimateTokensFromChars(skill.instructionChars) : null);
            const statusSummary = unavailable
              ? t('workshop.skillStatusUnavailable', { reason: skill.unavailableReason || t('workshop.skillUnavailableUnknownReason') })
              : automaticallyDiscoverable
                ? t('workshop.skillStatusAutoAndManual', { command: manualCommand })
                : t('workshop.skillStatusManualOnly', { command: manualCommand });
            return (
              <div className="list-item skill-list-item" key={skill.qualifiedName}>
                <div className="skill-card-header">
                  <div className="skill-title-block">
                    <div className="skill-title-row">
                      <span className="l-title">{skill.displayName}</span>
                      {skill.version !== '0.0.0' && <span className="tag">v{skill.version}</span>}
                      {skill.sourceType === 'standard' && (
                        <span className="tag">
                          {(() => {
                            const scope = standardSkillScope(skill);
                            return scope ? t(STANDARD_SKILL_SCOPE_KEYS[scope]) : t('workshop.skillSourceStandard');
                          })()}
                        </span>
                      )}
                      {skill.sourceType === 'local' && <span className="tag">{t('workshop.skillSourceLocalTag')}</span>}
                      {skill.sourceType === 'builtin' && <span className="tag">{t('workshop.skillSourceBuiltinTag')}</span>}
                      {unavailable && (
                        <span className="tag skill-unavailable-tag" title={skill.unavailableReason || t('workshop.skillUnavailableHint')}>
                          {t('workshop.skillUnavailable')}
                        </span>
                      )}
                    </div>
                    <code className="skill-qualified-name">{skill.qualifiedName}</code>
                  </div>
                  <label className="skill-discovery-control" title={t('workshop.skillAutoDiscoveryHint')}>
                    <span>
                      <strong>{t('workshop.skillAutoDiscovery')}</strong>
                      <small>{t(automaticallyDiscoverable ? 'workshop.skillAutoDiscoveryOn' : 'workshop.skillAutoDiscoveryOff')}</small>
                    </span>
                    <span className="switch">
                      <input
                        type="checkbox"
                        checked={automaticallyDiscoverable}
                        disabled={busy || unavailable}
                        onChange={(event) => void updateDiscovery(skill, event.target.checked)}
                      />
                      <span className="switch-slider" />
                    </span>
                  </label>
                </div>
                <div className="skill-card-body">
                  <div className="skill-field-label">{t('workshop.skillDescription')}</div>
                  <div className="skill-description" title={skill.description}>{skill.description}</div>
                  {permissions(skill).length > 0 && (
                    <div className="skill-permissions-row">
                      <span className="skill-field-label">{t('workshop.skillPermissions')}</span>
                      <div className="skill-permissions">
                        {permissions(skill).map((permission) => <span className="tool-tag" key={permission}>{permission}</span>)}
                      </div>
                    </div>
                  )}
                </div>
                <div className="skill-card-footer">
                  <div className="skill-card-footer-summary">
                    <small className={`skill-status-summary${unavailable ? ' is-unavailable' : ''}`}>{statusSummary}</small>
                    {estimatedTokens != null && (
                      <small className="skill-token-estimate">{t('workshop.skillEstimatedTokens', { tokens: estimatedTokens.toLocaleString() })}</small>
                    )}
                  </div>
                  <div className="skill-actions">
                    <button className="btn btn-sm" onClick={() => setDetails(skill)} aria-label={t('common.edit')} title={t('common.edit')}>
                      <Icon name="pencil" size={12} />
                    </button>
                    <button className="btn btn-sm btn-danger" disabled={busy} onClick={() => setPendingDelete(skill)} aria-label={t('workshop.uninstallSkill')}>
                      <Icon name="trash" size={12} />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {showFileChooser && (
        <SkillFileChooserDialog
          busy={busyName != null}
          onCancel={() => setShowFileChooser(false)}
          onConfirm={(files) => {
            setShowFileChooser(false);
            void inspectFiles(files);
          }}
        />
      )}
      {inspection && (
        <SkillInspectionDialog
          inspection={inspection}
          busy={busyName === inspection.qualifiedName}
          onCancel={() => setInspection(null)}
          onInstall={() => void install()}
        />
      )}
      {details && <SkillDetailsDialog skill={details} onClose={() => setDetails(null)} />}
      {pendingDelete && (
        <DeleteConfirmDialog
          title={t('workshop.uninstallSkillTitle')}
          itemName={pendingDelete.displayName}
          dangerText={t('workshop.uninstallSkill')}
          onCancel={() => setPendingDelete(null)}
          onConfirm={async () => {
            setBusyName(pendingDelete.qualifiedName);
            try {
              await uninstallSkill(pendingDelete.qualifiedName);
              const cleaned = await unmountSkillWorkspaceEverywhere(pendingDelete.installPath);
              await refresh();
              if (!cleaned) throw new Error(t('workshop.skillWorkspaceCleanupFailed'));
              addToast(t('workshop.skillUninstalled', { name: pendingDelete.displayName }));
            } catch (error) {
              addToast(t('workshop.skillUninstallFailed', { msg: (error as Error).message }), 'error');
            } finally {
              setBusyName(null);
            }
          }}
        />
      )}
    </div>
  );
}

function permissions(skill: SkillRecord): string[] {
  try {
    const value: unknown = JSON.parse(skill.permissionsJson);
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function SkillFileChooserDialog({ busy, onCancel, onConfirm }: {
  busy: boolean;
  onCancel: () => void;
  onConfirm: (files: File[]) => void;
}) {
  const t = useT();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  // iOS WKWebView 对 webkitdirectory 的文件夹选择不可靠，和 Android 一样走 zip。
  const platform = Capacitor.getPlatform();
  const isMobilePlatform = platform === 'android' || platform === 'ios';
  const selectedZip = skillZipFromSelection(selectedFiles);
  const selectedFolder = selectedFiles[0]?.webkitRelativePath.split('/')[0] || null;
  const selectedLabel = isMobilePlatform
    ? selectedZip?.name ?? selectedFiles[0]?.name ?? null
    : selectedFolder ?? selectedFiles[0]?.name ?? null;
  return (
    <Modal onClose={onCancel} size="compact">
      <div className="modal-head">
        <span className="typo-dialog-title dialog-title-inline">
          <Icon name="import" size={15} /> {t('workshop.skillChooseFileTitle')}
        </span>
        <button className="icon-btn" onClick={onCancel} aria-label={t('common.close')}><Icon name="x" /></button>
      </div>
      <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <button
          className="btn gameplay-file-btn"
          onClick={() => inputRef.current?.click()}
          disabled={busy}
          style={{ justifyContent: 'center', padding: '14px 12px' }}
        >
          <Icon name={isMobilePlatform ? 'file' : 'folder'} size={14} /> {selectedLabel ?? t(isMobilePlatform ? 'workshop.skillChooseZip' : 'workshop.skillChooseFolder')}
        </button>
        <div className="gameplay-summary">{t(isMobilePlatform ? 'workshop.skillChooseZipSummary' : 'workshop.skillChooseFolderSummary')}</div>
      </div>
      <div className="modal-foot">
        <button className="btn" onClick={onCancel}>{t('common.cancel')}</button>
        <button className="btn btn-primary" disabled={busy || selectedFiles.length === 0} onClick={() => onConfirm(selectedFiles)}>
          <Icon name="import" size={13} /> {t('workshop.installSkill')}
        </button>
      </div>
      <input
        ref={(element) => {
          inputRef.current = element;
          if (!element) return;
          if (isMobilePlatform) {
            element.removeAttribute('webkitdirectory');
            element.removeAttribute('directory');
          } else {
            element.setAttribute('webkitdirectory', '');
          }
        }}
        type="file"
        multiple={!isMobilePlatform}
        accept={isMobilePlatform ? '.zip,application/zip,application/x-zip-compressed' : undefined}
        hidden
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          setSelectedFiles(isMobilePlatform ? files.slice(0, 1) : files);
          event.target.value = '';
        }}
      />
    </Modal>
  );
}

function SkillInspectionDialog({ inspection, busy, onCancel, onInstall }: {
  inspection: Inspection;
  busy: boolean;
  onCancel: () => void;
  onInstall: () => void;
}) {
  const t = useT();
  return (
    <Modal onClose={onCancel} size="wide">
      <div className="modal-head">
        <span className="typo-dialog-title">{t('workshop.skillReviewTitle')}</span>
        <button className="icon-btn" onClick={onCancel}><Icon name="x" /></button>
      </div>
      <div className="modal-body skill-review">
        <div className="skill-review-summary">
          <strong>{inspection.metadata.displayName || inspection.metadata.name}</strong>
          <span className="tag">v{inspection.metadata.version}</span>
        </div>
        <p>{inspection.metadata.description}</p>
        <dl className="skill-detail-grid">
          <dt>{t('workshop.skillQualifiedName')}</dt><dd>{inspection.qualifiedName}</dd>
          <dt>{t('workshop.skillIntegrity')}</dt><dd className="mono">{inspection.integrityHash}</dd>
          <dt>{t('workshop.skillEstimatedTokenUsage')}</dt><dd>{t('workshop.skillEstimatedTokens', { tokens: inspection.estimatedTokens.toLocaleString() })}</dd>
          <dt>{t('workshop.skillFiles')}</dt><dd>{inspection.files.length} / {inspection.totalSize} B</dd>
          <dt>{t('workshop.skillActivation')}</dt><dd>{inspection.metadata.activation.mode}</dd>
          <dt>{t('workshop.skillPermissions')}</dt><dd>{inspection.permissions.join(', ') || t('workshop.skillNone')}</dd>
          <dt>{t('workshop.skillRequiredTools')}</dt><dd>{inspection.requiredTools.join(', ') || t('workshop.skillNone')}</dd>
        </dl>
        {inspection.warnings.length > 0 && <div className="skill-warning">{inspection.warnings.join(' ')}</div>}
        <div className="skills-hint">{t('workshop.skillInstallDisabledHint')}</div>
      </div>
      <div className="modal-foot">
        <button className="btn" onClick={onCancel}>{t('common.cancel')}</button>
        <button className="btn btn-primary" disabled={busy} onClick={onInstall}>{t('workshop.installSkill')}</button>
      </div>
    </Modal>
  );
}

const STANDARD_SKILL_SCOPE_KEYS = {
  project: 'workshop.skillScopeProject',
  user: 'workshop.skillScopeUser',
} as const;

function standardSkillScope(skill: SkillRecord): keyof typeof STANDARD_SKILL_SCOPE_KEYS | null {
  if (skill.sourceType !== 'standard') return null;
  const match = /^agents\/(project|user)\//.exec(skill.qualifiedName);
  return match ? (match[1] as keyof typeof STANDARD_SKILL_SCOPE_KEYS) : null;
}

function SkillDetailsDialog({ skill, onClose }: { skill: SkillRecord; onClose: () => void }) {
  const t = useT();
  const scope = standardSkillScope(skill);
  const sourceLabel = skill.sourceType === 'standard'
    ? scope
      ? t('workshop.skillSourceScoped', { scope: t(STANDARD_SKILL_SCOPE_KEYS[scope]) })
      : t('workshop.skillSourceStandard')
    : skill.sourceType === 'builtin'
      ? t('workshop.skillSourceBuiltin')
      : t('workshop.skillSourceLocal');
  return (
    <Modal onClose={onClose} size="wide">
      <div className="modal-head">
        <span className="typo-dialog-title">{t('workshop.skillDetails')}</span>
        <button className="icon-btn" onClick={onClose}><Icon name="x" /></button>
      </div>
      <div className="modal-body">
        <h3>{skill.displayName} <span className="tag">v{skill.version}</span></h3>
        <p>{skill.description}</p>
        <dl className="skill-detail-grid">
          <dt>{t('workshop.skillQualifiedName')}</dt><dd>{skill.qualifiedName}</dd>
          <dt>{t('workshop.skillSource')}</dt><dd>{sourceLabel}</dd>
          <dt>{t('workshop.skillIntegrity')}</dt><dd className="mono">{skill.integrityHash}</dd>
          <dt>{t('workshop.skillEstimatedTokenUsage')}</dt><dd>{skill.estimatedTokens != null ? t('workshop.skillEstimatedTokens', { tokens: skill.estimatedTokens.toLocaleString() }) : '—'}</dd>
          <dt>{t('workshop.skillAutoDiscovery')}</dt><dd>{!skill.unavailableReason && skill.enabled && skill.activationMode !== 'disabled' ? t(skill.activationMode === 'auto' ? 'workshop.skillAutoDiscoveryOn' : 'workshop.skillAutoDiscoveryOff') : t('workshop.skillUnavailable')}</dd>
          <dt>{t('workshop.skillTrust')}</dt><dd>{skill.trustState}</dd>
          <dt>{t('workshop.skillPermissions')}</dt><dd>{permissions(skill).join(', ') || t('workshop.skillNone')}</dd>
        </dl>
      </div>
      <div className="modal-foot"><button className="btn" onClick={onClose}>{t('common.close')}</button></div>
    </Modal>
  );
}
