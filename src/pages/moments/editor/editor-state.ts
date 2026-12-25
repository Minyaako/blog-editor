import { COPY } from '../../../app/copy'
import type { MomentRecord } from '../../../contracts/moment'

void COPY

export interface MomentFormIssue {
  code: string
  path: string
  message: string
}

export interface SplitPublishedAt {
  localValue: string
  zone: string
}

export interface SplitLocalDateTimeFraction {
  localValue: string
  fractionDigits: string
}

const DRAFT_PREFIX = 'minyako-editor.moment-draft:example-owner/example-blog:editor-preview:'
const PREVIEW_BASE_URL = 'https://preview.example.invalid'
const localDateTimePattern = /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})T(?<hour>\d{2}):(?<minute>\d{2}):(?<second>\d{2})(?:\.\d+)?$/
const localDateTimeWholeSecondsPattern = /^(?<local>\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(?<fraction>\d+))?$/
const zonePattern = /^(?:Z|(?<hour>[+-]\d{2}):(?<minute>\d{2}))$/

function issue(code: string, path: string, message: string): MomentFormIssue {
  return { code, path, message }
}

export function momentDraftKey(id: string): string {
  return `${DRAFT_PREFIX}${id}`
}

export function momentPreviewUrl(id: string): string {
  return new URL(`/moments/${encodeURIComponent(id)}`, PREVIEW_BASE_URL).toString()
}

function parseLocalParts(localValue: string): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
  const match = localDateTimePattern.exec(localValue)
  if (!match?.groups) throw new Error(COPY.momentEditor.validationMessages.publishedAtInvalid)
  const year = Number(match.groups.year)
  const month = Number(match.groups.month)
  const day = Number(match.groups.day)
  const hour = Number(match.groups.hour)
  const minute = Number(match.groups.minute)
  const second = Number(match.groups.second)
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate()
  if (
    !Number.isInteger(year)
    || month < 1
    || month > 12
    || day < 1
    || day > daysInMonth
    || hour < 0
    || hour > 23
    || minute < 0
    || minute > 59
    || second < 0
    || second > 59
  ) {
    throw new Error(COPY.momentEditor.validationMessages.publishedAtInvalid)
  }
  return { year, month, day, hour, minute, second }
}

function validateZone(zone: string): void {
  if (zone === 'Z') return
  const match = zonePattern.exec(zone)
  if (!match?.groups) throw new Error(COPY.momentEditor.validationMessages.publishedAtInvalid)
  const hour = Math.abs(Number(match.groups.hour))
  const minute = Number(match.groups.minute)
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour > 14 || minute > 59 || (hour === 14 && minute !== 0)) {
    throw new Error(COPY.momentEditor.validationMessages.publishedAtInvalid)
  }
}

export function composePublishedAt(localValue: string, zone: string): string {
  parseLocalParts(localValue)
  validateZone(zone)
  return `${localValue}${zone}`
}

export function splitLocalDateTimeFraction(localValue: string): SplitLocalDateTimeFraction {
  const match = localDateTimeWholeSecondsPattern.exec(localValue.trim())
  if (!match?.groups) throw new Error(COPY.momentEditor.validationMessages.publishedAtInvalid)
  parseLocalParts(match.groups.local)
  return {
    localValue: match.groups.local,
    fractionDigits: match.groups.fraction ?? '',
  }
}

export function composeLocalDateTimeFraction(localValue: string, fractionDigits: string): string {
  parseLocalParts(localValue)
  const trimmedFraction = fractionDigits.trim()
  if (trimmedFraction === '') return localValue
  if (!/^\d+$/.test(trimmedFraction)) throw new Error(COPY.momentEditor.validationMessages.publishedAtInvalid)
  return `${localValue}.${trimmedFraction}`
}

export function splitPublishedAt(value: string): SplitPublishedAt {
  const match = /^(?<local>\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?)(?<zone>Z|[+-]\d{2}:\d{2})$/.exec(value.trim())
  if (!match?.groups) throw new Error(COPY.momentEditor.validationMessages.publishedAtInvalid)
  composePublishedAt(match.groups.local, match.groups.zone)
  return { localValue: match.groups.local, zone: match.groups.zone }
}

export function momentFormIssues(record: MomentRecord, registeredTagIds: ReadonlySet<string>): MomentFormIssue[] {
  const issues: MomentFormIssue[] = []

  if (record.body.trim() === '') {
    issues.push(issue('MOMENT_BODY_EMPTY', 'body', COPY.momentEditor.validationMessages.bodyEmpty))
  }

  const seen = new Set<string>()
  for (const [index, tag] of record.tags.entries()) {
    if (seen.has(tag)) {
      issues.push(issue('MOMENT_TAG_DUPLICATE', `tags[${index}]`, COPY.momentEditor.validationMessages.tagDuplicate))
      continue
    }
    seen.add(tag)
    if (!registeredTagIds.has(tag)) {
      issues.push(issue('MOMENT_TAG_UNKNOWN', `tags[${index}]`, COPY.momentEditor.validationMessages.tagUnknown))
    }
  }

  return issues
}

export function momentRemoteValidationIssue(): MomentFormIssue {
  return issue(
    'EDITOR_SAVE_REMOTE_VALIDATION_REQUIRED',
    'expectedParent',
    COPY.articleEditor.remoteValidationRequired,
  )
}
