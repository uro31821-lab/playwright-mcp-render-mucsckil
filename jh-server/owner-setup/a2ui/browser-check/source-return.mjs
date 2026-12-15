import assert from 'node:assert/strict';

// Synthetic host round trip only. No navigation or device operation.
export async function exerciseReturn(page, frame, link, snapshot, before) {
  const guarded = await link.evaluate(node => !node.closest('.jh-handoff-sources') || !!node.closest('[data-picker="pickle"]'));
  const selected = () => frame.locator('button[aria-pressed="true"]').allTextContents();
  const original = await selected();
  await link.click();
  if (guarded) {
    await link.evaluate(node => {
      node.click();
      node.blur();
      const win = node.ownerDocument.defaultView;
      win.dispatchEvent(new win.Event('blur'));
      win.dispatchEvent(new win.Event('focus'));
    });
    assert(await link.evaluate(node => node.ownerDocument.activeElement === node), 'Restore source focus on return');
    assert.deepEqual(await selected(), original);
    await page.waitForTimeout(80);
    assert.equal((await snapshot(page)).openLinks.length, before + 1, 'Double activation opened the source twice');
  }
  return guarded;
}
