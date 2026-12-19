import { requireOptionalNativeModule } from 'expo';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  NativeAlbumPreviewItem,
  NativeAlbumPreviewPage,
  NativePhotoAlbum,
} from '../../../../modules/native/src/KlodaSyncRuntimeModule';

interface MediaBucketsNative {
  albumCoverPreview?(albumId: string): Promise<string | null>;
  albumPreviewPage?(albumId: string, offset: number): Promise<NativeAlbumPreviewPage>;
  albumPreviewThumb?(albumId: string, assetId: string): Promise<string | null>;
}

const runtime = requireOptionalNativeModule<MediaBucketsNative>('KlodaSyncRuntime');
const MAX_CONCURRENT_COVERS = 4;

export function useMediaBuckets(photoAlbums: NativePhotoAlbum[]) {
  const [coverUris, setCoverUris] = useState<Record<string, string | null>>({});
  const coverInFlight = useRef<Set<string>>(new Set());

  const [previewAlbum, setPreviewAlbum] = useState<NativePhotoAlbum | null>(null);
  const [previewItems, setPreviewItems] = useState<NativeAlbumPreviewItem[]>([]);
  const [previewHasMore, setPreviewHasMore] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewThumbs, setPreviewThumbs] = useState<Record<string, string | null>>({});
  const thumbInFlight = useRef<Set<string>>(new Set());
  const previewSessionRef = useRef(0);

  const requestCover = useCallback((album: NativePhotoAlbum) => {
    if (!runtime?.albumCoverPreview) return;
    if (album.id in coverUris || coverInFlight.current.has(album.id)) return;
    coverInFlight.current.add(album.id);
    void runtime.albumCoverPreview(album.id)
      .then((uri) => {
        setCoverUris((prev) => (album.id in prev ? prev : { ...prev, [album.id]: uri ?? null }));
      })
      .catch((err) => {
        if (__DEV__) console.warn('[media-buckets] albumCoverPreview failed:', album.id, err);
        setCoverUris((prev) => (album.id in prev ? prev : { ...prev, [album.id]: null }));
      })
      .finally(() => {
        coverInFlight.current.delete(album.id);
      });
  }, [coverUris]);

  useEffect(() => {
    if (!runtime?.albumCoverPreview || photoAlbums.length === 0) return;
    const available = MAX_CONCURRENT_COVERS - coverInFlight.current.size;
    if (available <= 0) return;
    const pending = photoAlbums.filter((album) => !(album.id in coverUris) && !coverInFlight.current.has(album.id));
    pending.slice(0, available).forEach((album) => {
      requestCover(album);
    });
  }, [photoAlbums, coverUris, requestCover]);

  const fetchPreviewPage = useCallback((album: NativePhotoAlbum, offset: number, append: boolean, session: number) => {
    if (!runtime?.albumPreviewPage) {
      setPreviewItems([]);
      setPreviewHasMore(false);
      setPreviewLoading(false);
      return;
    }
    setPreviewLoading(true);
    void runtime.albumPreviewPage(album.id, offset)
      .then((page) => {
        if (previewSessionRef.current !== session) return;
        setPreviewItems((prev) => (append ? [...prev, ...page.items] : page.items));
        setPreviewHasMore(page.hasMore);
      })
      .catch((err) => {
        if (__DEV__) console.warn('[media-buckets] albumPreviewPage failed:', album.id, err);
        if (previewSessionRef.current !== session) return;
        if (!append) setPreviewItems([]);
        setPreviewHasMore(false);
      })
      .finally(() => {
        if (previewSessionRef.current === session) setPreviewLoading(false);
      });
  }, []);

  const openPreview = useCallback((album: NativePhotoAlbum) => {
    const session = ++previewSessionRef.current;
    setPreviewAlbum(album);
    setPreviewItems([]);
    setPreviewHasMore(false);
    setPreviewThumbs({});
    thumbInFlight.current.clear();
    fetchPreviewPage(album, 0, false, session);
  }, [fetchPreviewPage]);

  const closePreview = useCallback(() => {
    previewSessionRef.current += 1;
    setPreviewAlbum(null);
    setPreviewItems([]);
    setPreviewHasMore(false);
    setPreviewLoading(false);
    setPreviewThumbs({});
    thumbInFlight.current.clear();
  }, []);

  const loadMorePreview = useCallback(() => {
    if (!previewAlbum || previewLoading || !previewHasMore) return;
    fetchPreviewPage(previewAlbum, previewItems.length, true, previewSessionRef.current);
  }, [previewAlbum, previewLoading, previewHasMore, previewItems.length, fetchPreviewPage]);

  const requestThumb = useCallback((albumId: string, assetId: string) => {
    if (!runtime?.albumPreviewThumb) return;
    const key = `${albumId}:${assetId}`;
    if (key in previewThumbs || thumbInFlight.current.has(key)) return;
    thumbInFlight.current.add(key);
    void runtime.albumPreviewThumb(albumId, assetId)
      .then((uri) => {
        setPreviewThumbs((prev) => (key in prev ? prev : { ...prev, [key]: uri ?? null }));
      })
      .catch((err) => {
        if (__DEV__) console.warn('[media-buckets] albumPreviewThumb failed:', albumId, assetId, err);
        setPreviewThumbs((prev) => (key in prev ? prev : { ...prev, [key]: null }));
      })
      .finally(() => {
        thumbInFlight.current.delete(key);
      });
  }, [previewThumbs]);

  return {
    coverUris,
    requestCover,
    previewAlbum,
    previewItems,
    previewHasMore,
    previewLoading,
    previewThumbs,
    openPreview,
    closePreview,
    loadMorePreview,
    requestThumb,
    canPreview: !!runtime?.albumPreviewPage,
  };
}
