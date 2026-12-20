import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { gallery, type GalleryPage } from '../../../shared/api/gallery';
import type { HeroPhoto } from '../ui/hero-mosaic';

let cachedHeroPhotos: HeroPhoto[] = [];
let cachedHeroPermission: GalleryPage['permission'] | null = null;

export function useHeroPhotos(sourceCount: number) {
  const [heroPhotos, setHeroPhotos] = useState<HeroPhoto[]>(() => (sourceCount > 0 ? cachedHeroPhotos : []));
  const [heroPermission, setHeroPermission] = useState<GalleryPage['permission'] | null>(() => (sourceCount > 0 ? cachedHeroPermission : null));
  const [heroLoading, setHeroLoading] = useState<boolean>(() => sourceCount > 0 && cachedHeroPhotos.length === 0);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active' && sourceCount > 0) setReloadKey((k) => k + 1);
    });
    return () => sub.remove();
  }, [sourceCount]);

  useEffect(() => {
    let alive = true;
    if (sourceCount === 0) {
      cachedHeroPhotos = [];
      cachedHeroPermission = null;
      setHeroPhotos([]);
      setHeroPermission(null);
      setHeroLoading(false);
      return;
    }
    if (cachedHeroPhotos.length === 0) setHeroLoading(true);
    const loadHero = async () => {
      try {
        const first = (await gallery.sources())[0];
        if (!alive) return;
        if (!first) {
          cachedHeroPhotos = [];
          cachedHeroPermission = null;
          setHeroPhotos([]);
          setHeroPermission(null);
          return;
        }
        const page = await gallery.page(first.id, 0);
        if (!alive) return;
        cachedHeroPermission = page.permission;
        setHeroPermission(page.permission);
        if (page.permission === 'denied' || page.items.length === 0) {
          cachedHeroPhotos = [];
          setHeroPhotos([]);
          return;
        }
        const previews = await Promise.all(page.items.slice(0, 4).map(async (item) => {
          const uri = await gallery.preview(first.id, item.id);
          return uri ? { id: item.id, uri } : null;
        }));
        const loaded = previews.filter((item): item is HeroPhoto => item !== null);
        if (alive) {
          cachedHeroPhotos = loaded;
          setHeroPhotos(loaded);
        }
      } catch {
        if (alive && cachedHeroPhotos.length === 0) setHeroPhotos([]);
      } finally {
        if (alive) setHeroLoading(false);
      }
    };
    void loadHero();
    return () => { alive = false; };
  }, [sourceCount, reloadKey]);

  const manageLimited = () => {
    void gallery.presentLimitedPicker().then((updated) => {
      if (updated) setReloadKey((k) => k + 1);
    }).catch((err) => {
      if (__DEV__) console.warn('[home] presentLimitedPicker failed:', err);
    });
  };

  return { heroPhotos, heroPermission, heroLoading, manageLimited };
}
