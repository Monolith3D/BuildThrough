interface HTMLDialogElement {
  mUiReturnFocus?: HTMLElement | null;
}

interface Window {
  MonolithUI: Readonly<{
    version: string;
    enhance: (root?: ParentNode | null) => ParentNode;
  }>;
}

(function (global: Window) {
  "use strict";

  function enhanceTabs(root: ParentNode): void {
    root.querySelectorAll<HTMLElement>('[data-m-ui-tabs]').forEach(function (tablist) {
      if (tablist.dataset.mUiEnhanced === 'true') return;
      tablist.dataset.mUiEnhanced = 'true';
      const tabs = Array.from(tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]'));

      const enabledTabs = tabs.filter(function (tab) {
        return !tab.disabled && tab.getAttribute('aria-disabled') !== 'true';
      });

      function activate(tab: HTMLButtonElement | undefined, focus: boolean): void {
        if (!tab || tab.disabled || tab.getAttribute('aria-disabled') === 'true') return;
        tabs.forEach(function (item) {
          const selected = item === tab;
          item.setAttribute('aria-selected', String(selected));
          item.tabIndex = selected ? 0 : -1;
          const panelId = item.getAttribute('aria-controls');
          const panel = panelId && document.getElementById(panelId);
          if (panel) panel.hidden = !selected;
        });
        if (focus) tab.focus();
      }

      tabs.forEach(function (tab) {
        tab.addEventListener('click', function () { activate(tab, false); });
        tab.addEventListener('keydown', function (event) {
          const index = enabledTabs.indexOf(tab);
          let next: HTMLButtonElement | undefined;
          if (index < 0 || !enabledTabs.length) return;
          const vertical = tablist.getAttribute('aria-orientation') === 'vertical';
          if ((!vertical && event.key === 'ArrowRight') || (vertical && event.key === 'ArrowDown')) next = enabledTabs[(index + 1) % enabledTabs.length];
          if ((!vertical && event.key === 'ArrowLeft') || (vertical && event.key === 'ArrowUp')) next = enabledTabs[(index - 1 + enabledTabs.length) % enabledTabs.length];
          if (event.key === 'Home') next = enabledTabs[0];
          if (event.key === 'End') next = enabledTabs[enabledTabs.length - 1];
          if (!next) return;
          event.preventDefault();
          activate(next, true);
        });
      });
      const initial = enabledTabs.find(function (tab) { return tab.getAttribute('aria-selected') === 'true'; }) || enabledTabs[0];
      if (initial) activate(initial, false);
    });
  }

  function enhanceDialogs(root: ParentNode): void {
    root.querySelectorAll<HTMLElement>('[data-m-ui-dialog-open]').forEach(function (trigger) {
      if (trigger.dataset.mUiEnhanced === 'true') return;
      trigger.dataset.mUiEnhanced = 'true';
      trigger.addEventListener('click', function () {
        const dialogId = trigger.getAttribute('data-m-ui-dialog-open');
        const dialog = dialogId ? document.getElementById(dialogId) : null;
        if (dialog instanceof HTMLDialogElement) {
          dialog.mUiReturnFocus = trigger;
          dialog.showModal();
        }
      });
    });
    root.querySelectorAll<HTMLButtonElement>('[data-m-ui-dialog-close]').forEach(function (trigger) {
      if (trigger.dataset.mUiEnhanced === 'true') return;
      trigger.dataset.mUiEnhanced = 'true';
      trigger.addEventListener('click', function () {
        const dialog = trigger.closest<HTMLDialogElement>('dialog');
        if (dialog) dialog.close(trigger.value || 'close');
      });
    });
    root.querySelectorAll<HTMLDialogElement>('dialog.m-ui-dialog').forEach(function (dialog) {
      if (dialog.dataset.mUiCloseEnhanced === 'true') return;
      dialog.dataset.mUiCloseEnhanced = 'true';
      dialog.addEventListener('keydown', function (event) {
        if (event.key !== 'Escape' || !dialog.open) return;
        event.preventDefault();
        dialog.close('cancel');
      });
      dialog.addEventListener('close', function () {
        if (dialog.mUiReturnFocus) {
          dialog.mUiReturnFocus.focus();
        }
        dialog.mUiReturnFocus = null;
      });
    });
  }

  function enhance(root?: ParentNode | null): ParentNode {
    const scope = root && (root as { querySelectorAll?: ParentNode['querySelectorAll'] }).querySelectorAll ? root : document;
    enhanceTabs(scope);
    enhanceDialogs(scope);
    return scope;
  }

  global.MonolithUI = Object.freeze({ version: '2.1.0', enhance: enhance });
})(window);
