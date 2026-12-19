import { requireOptionalNativeModule } from 'expo';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  NativeAlbumPreviewItem,
  NativeAlbumPreviewPage,
  NativePhotoAlbum,
} from '../../../../modules/native/src/KlodaSyncRuntimeModule';

interface MediaBucketsNative {
  albumCoverPreview?(albumId: string, coverAssetId?: string): Promise<string | null>;
  albumPreviewPage?(albumId: string, offset: number, limit?: number): Promise<NativeAlbumPreviewPage>;
  albumPreviewThumb?(albumId: string, assetId: string): Promise<string | null>;
}

const runtime = requireOptionalNativeModule<MediaBucketsNative>('KlodaSyncRuntime');
const PREVIEW_PAGE_LIMIT = 24;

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
    void runtime.albumCoverPreview(album.id, album.coverAssetId)
      .then((uri) => {
        setCoverUris((prev) => (album.id in prev ? prev : { ...prev, [album.id]: uri ?? null }));
      })
      .catch(() => {
        setCoverUris((prev) => (album.id in prev ? prev : { ...prev, [album.id]: null }));
      })
      .finally(() => {
        coverInFlight.current.delete(album.id);
      });
  }, [coverUris]);

  useEffect(() => {
    if (!runtime?.albumCoverPreview || photoAlbums.length === 0) return;
    photoAlbums.slice(0, 12).forEach((album) => {
      if (!(album.id in coverUris) && !coverInFlight.current.has(album.id)) {
        requestCover(album);
      }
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
    void runtime.albumPreviewPage(album.id, offset, PREVIEW_PAGE_LIMIT)
      .then((page) => {
        if (previewSessionRef.current !== session) return;
        setPreviewItems((prev) => (append ? [...prev, ...page.items] : page.items));
        setPreviewHasMore(page.hasMore);
      })
      .catch(() => {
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
      .catch(() => {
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
