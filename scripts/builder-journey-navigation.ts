import type { Page } from 'playwright';

export async function advanceAssemblyStep(page: Page, firstStep: string): Promise<void> {
  await page.waitForFunction(() => {
    const label = document.getElementById('playLbl')?.textContent?.trim();
    const next = document.getElementById('next') as HTMLButtonElement | null;
    return next && !next.disabled && (label === 'Play' || label === 'Replay');
  });
  await page.locator('#next').click();
  await page.waitForFunction(title => {
    const current = document.getElementById('pvTitle')?.textContent?.trim();
    const next = document.getElementById('next') as HTMLButtonElement | null;
    return (current && current !== title) || (next && !next.disabled && document.getElementById('playLbl')?.textContent?.trim() === 'Replay');
  }, firstStep);
  if (await page.locator('#pvTitle').innerText() === firstStep) await page.locator('#next').click();
  await page.waitForFunction(title => {
    const current = document.getElementById('pvTitle')?.textContent?.trim();
    return current && current !== title;
  }, firstStep);
}
