/** Optional numbered-menu evidence. A match never grants execution authority. */
import {MENU_REF_PATTERN} from './menu-scope.mjs';

export function createDisplayedChoiceSchema(z) {
  return z.object({
    number: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    label: z.string().min(1).max(300).regex(/\S/u),
    menuRef: z.string().regex(MENU_REF_PATTERN).optional()
  }).strict().describe('직전에 실제 표시된 원 목록의 번호와 정확한 항목명입니다. 현재 다시 조회한 목록으로 이전 값을 바꾸지 않습니다.');
}

/** Existing native widget selections may omit this additive evidence. */
export function displayedChoiceMatches(items, id, displayedChoice) {
  if (displayedChoice === undefined) return true;
  if (!Array.isArray(items) || !displayedChoice ||
      !Number.isSafeInteger(displayedChoice.number) ||
      displayedChoice.number < 1 || displayedChoice.number > items.length) return false;
  const item = items[displayedChoice.number - 1];
  return !!item && item.id === id && item.label === displayedChoice.label;
}
