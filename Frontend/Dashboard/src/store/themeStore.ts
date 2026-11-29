import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import '../../../assets/js/theme.js';

export type ThemeMode = 'dark' | 'light';
export type ThemePreference = ThemeMode | 'system';

declare global {
  interface Window {
    RevlumaTheme: {
      preference: () => ThemePreference;
      resolve: (preference: ThemePreference) => ThemeMode;
    };
  }
}

export function resolveTheme(preference: ThemePreference): ThemeMode {
  return window.RevlumaTheme.resolve(preference);
}

function initialPreference(): ThemePreference {
  return window.RevlumaTheme.preference();
}

interface ThemeState {
  theme: ThemeMode;
  preference: ThemePreference;
}

interface ThemeActions {
  setTheme: (theme: ThemePreference) => void;
  toggleTheme: () => void;
  initializeTheme: () => () => void;
}

type ThemeStore = ThemeState & ThemeActions;

export const useThemeStore = create<ThemeStore>()(
  persist(
    (set, get) => ({
      theme: resolveTheme(initialPreference()),
      preference: initialPreference(),

      setTheme: (theme) => {
        set({ preference: theme, theme: resolveTheme(theme) });
      },

      toggleTheme: () => {
        const next = get().theme === 'dark' ? 'light' : 'dark';
        get().setTheme(next);
      },

      initializeTheme: () => {
        const media = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
        const update = () => set({ theme: resolveTheme(get().preference) });
        update();
        if (media?.addEventListener) {
          media.addEventListener('change', update);
          return () => media.removeEventListener('change', update);
        }
        media?.addListener?.(update);
        return () => media?.removeListener?.(update);
      }
    }),
    {
      name: 'rv-theme',
      // Older records contain a resolved theme only. Preserve it as an explicit
      // choice: we cannot infer whether an older dark preference was intentional.
      // The boot script (assets/js/theme.js) has already read the stored record.
      merge: (_persisted, current) => {
        const preference = initialPreference();
        return { ...current, preference, theme: resolveTheme(preference) };
      },
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        preference: state.preference,
        theme: state.theme
      })
    }
  )
);
