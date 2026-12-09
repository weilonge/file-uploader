# Local GCS fixture

The fake-gcs-server container mounts this directory at `/data`.
Create a local bucket directory named `file-uploader-local` before starting Docker:

```sh
mkdir -p emulators/gcs/file-uploader-local
```

The directory is ignored by Git. The emulator stores local data here; do not put secrets in it.
