use super::*;
use cap_std::fs::Dir;

fn remove_matching(dir: &Dir, name: &str, identity: &[u8; 24], entry: &Entry) -> Result<()> {
    match dir.symlink_metadata(name) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(io(error)),
        Ok(_) => {
            checked(dir, name, identity, entry)?;
            dir.remove_file(name).map_err(io)
        }
    }
}

pub(in super::super) fn remove_live(store: &Store, item: &Item) -> Result<()> {
    let dirs = directories(store, item)?;
    let path_record = crate::backup_layout::lookup(&store.conn, &item.entry.operation.id)?;
    let modern = path_record.is_some();
    let objects = crate::backup_layout::objects_dir(&dirs, modern, false)?;
    let staging = crate::backup_layout::staging_dir(&dirs, modern, false)?;
    let saved = item
        .saved
        .as_ref()
        .filter(|s| s.ready)
        .ok_or(Error::OutcomeUnknown)?;
    checked(
        &objects,
        &keep(&item.entry.operation.id),
        &saved.copy,
        &item.entry,
    )?;
    remove_matching(
        &objects,
        &final_name(&item.entry.operation.id),
        &saved.live,
        &item.entry,
    )?;
    remove_matching(
        &staging,
        &part(&item.entry.operation.id),
        &saved.live,
        &item.entry,
    )?;
    if let Some(identity) = saved.restore {
        remove_matching(
            &objects,
            &restored(&item.entry.operation.id),
            &identity,
            &item.entry,
        )?;
    }
    if let Some(rec) = &path_record {
        crate::backup_layout::remove_visible_if_owned(
            &dirs,
            rec,
            &saved.live,
            item.entry.operation.size,
            &item.entry.operation.sha256,
        )?;
    }
    backup_root::sync_dir(&objects)?;
    backup_root::sync_dir(&staging)?;
    dirs.sync()?;
    Ok(())
}

pub(in super::super) fn can_restore(store: &Store, item: &Item) -> Result<()> {
    let saved = item
        .saved
        .as_ref()
        .filter(|s| s.ready)
        .ok_or(Error::OutcomeUnknown)?;
    let dirs = directories(store, item)?;
    let id = &item.entry.operation.id;
    let modern = crate::backup_layout::lookup(&store.conn, id)?.is_some();
    let objects = crate::backup_layout::objects_dir(&dirs, modern, false)?;
    let staging = crate::backup_layout::staging_dir(&dirs, modern, false)?;
    checked(&objects, &keep(id), &saved.copy, &item.entry)?;
    for (dir, name) in [(&objects, final_name(id)), (&staging, part(id))] {
        match dir.symlink_metadata(&name) {
            Ok(_) => {
                checked(
                    dir,
                    &name,
                    &saved.restore.ok_or(Error::Conflict)?,
                    &item.entry,
                )?;
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(io(e)),
        }
    }
    if objects.symlink_metadata(restored(id)).is_ok() {
        let file = backup_root::open_file(&objects, &restored(id), false, false)?;
        if Some(backup_root::file_identity(&file)?) != saved.restore {
            return Err(Error::Conflict);
        }
    }
    Ok(())
}

pub(in super::super) fn purge(store: &mut Store, id: &str, live: bool) -> Result<()> {
    let items = load(store)?;
    let item = items.get(id).ok_or(Error::NotFound)?;
    let dirs = directories(store, item)?;
    let path_record = crate::backup_layout::lookup(&store.conn, id)?;
    let modern = path_record.is_some();
    let objects = crate::backup_layout::objects_dir(&dirs, modern, false)?;
    let staging = crate::backup_layout::staging_dir(&dirs, modern, false)?;
    let saved = item
        .saved
        .as_ref()
        .filter(|s| s.ready)
        .ok_or(Error::OutcomeUnknown)?;
    if live {
        remove_matching(&objects, &final_name(id), &saved.live, &item.entry)?;
        remove_matching(&staging, &part(id), &saved.live, &item.entry)?;
        if let Some(rec) = &path_record {
            crate::backup_layout::remove_visible_if_owned(
                &dirs,
                rec,
                &saved.live,
                item.entry.operation.size,
                &item.entry.operation.sha256,
            )?;
        }
    }
    // Each unlink is exact, hash-checked and retryable; no directory scanning or recursive removal.
    remove_matching(&objects, &keep(id), &saved.copy, &item.entry)?;
    if let Some(identity) = saved.restore {
        remove_matching(&objects, &restored(id), &identity, &item.entry)?;
    }
    backup_root::sync_dir(&objects)?;
    backup_root::sync_dir(&staging)?;
    dirs.sync()?;
    Ok(())
}
