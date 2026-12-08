import { useRef, useState } from "react";
import { Button, Group, Progress, Stack, Text } from "@mantine/core";
import { IconUpload } from "@tabler/icons-react";
import { auth } from "../firebase";
import { isAdminUser } from "../adminAccess";
import { mediaRequest, uploadOriginal } from "../mediaClient";
import { MAX_BATCH_FILES, MAX_PHOTO_BYTES, photoType } from "../mediaSchema.mjs";

async function savePhoto(slug, job, onProgress) {
  const admin = { admin: true };
  if (!job.receipt) {
    job.receipt = await mediaRequest("start", slug, { filename: job.file.name, size: job.file.size }, admin);
  }
  try {
    if (!job.received) {
      await uploadOriginal(job.receipt, job.file, onProgress);
      job.received = true;
    }
    await mediaRequest("finish", slug, { id: job.receipt.id }, admin);
  } catch (error) {
    if ([403, 404, 410].includes(error.status)) {
      job.receipt = null;
      job.received = false;
      onProgress(0);
    }
    throw error;
  }
}

export default function R2UploadWidget({ gallerySlug }) {
  const input = useRef(null);
  const jobs = useRef([]);
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [progress, setProgress] = useState([]);

  const showProgress = () => setProgress(jobs.current.map(({ id, file, uploaded, state, error }) =>
    ({ id, name: file.name, size: file.size, uploaded, state, error })));

  async function run() {
    if (running.current) return;
    if (!isAdminUser(auth.currentUser)) { setMessage("Photographer access required."); return; }
    running.current = true;
    setBusy(true);
    setMessage("");
    const queue = jobs.current.filter(job => job.state !== "saved");
    queue.forEach(job => { job.state = "queued"; job.error = ""; });
    showProgress();
    let next = 0;
    async function worker() {
      while (next < queue.length) {
        const job = queue[next++];
        job.state = "uploading";
        showProgress();
        try {
          await savePhoto(gallerySlug, job, uploaded => {
            job.uploaded = Math.min(uploaded, job.file.size);
            showProgress();
          });
          job.state = "saved";
        } catch (error) {
          job.state = "failed";
          job.error = error.message;
        }
        showProgress();
      }
    }
    try {
      await Promise.all(Array.from({ length: Math.min(3, queue.length) }, worker));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  function handleFiles(event) {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    if (running.current || !files.length) return;
    if (files.length > MAX_BATCH_FILES || files.some(file => !file.size || file.size > MAX_PHOTO_BYTES || !photoType(file.name))) {
      setMessage(`Choose up to ${MAX_BATCH_FILES} JPG, PNG, WebP or HEIC photos, each up to 50 MB.`);
      return;
    }
    jobs.current = files.map((file, id) => ({ id, file, uploaded: 0, state: "queued" }));
    void run();
  }

  const saved = progress.filter(job => job.state === "saved").length;
  const failed = progress.filter(job => job.state === "failed").length;
  const totalBytes = progress.reduce((total, job) => total + job.size, 0);
  const sentBytes = progress.reduce((total, job) => total + job.uploaded, 0);
  return <Stack gap="xs" py="md">
    <Group gap="sm">
      <input ref={input} type="file" multiple accept=".jpg,.jpeg,.png,.webp,.heic,.heif" hidden onChange={handleFiles} />
      <Button leftSection={<IconUpload size={15} />} onClick={() => input.current.click()} loading={busy}>Upload Photos</Button>
      {failed > 0 && <Button variant="light" onClick={run} disabled={busy}>Retry failed photos</Button>}
    </Group>
    {message && <Text size="sm" role="status">{message}</Text>}
    {progress.length > 0 && <Stack gap={4}>
      <Text size="sm" role="status">{saved} of {progress.length} photos saved{failed ? ` · ${failed} failed` : ""}</Text>
      <Progress value={sentBytes / totalBytes * 100} aria-label="Overall upload progress" />
      {(busy || failed > 0) && <Stack gap={4} mah={160} style={{ overflowY: "auto" }}>
        {progress.filter(job => job.state === "uploading" || job.state === "failed").map(job => (
          <div key={job.id}>
            <Text size="xs">{job.name} {job.error ? `· ${job.error}` : job.uploaded === job.size ? "· Processing" : ""}</Text>
            {!job.error && <Progress size="xs" value={job.uploaded / job.size * 100} aria-label={`Upload progress for ${job.name}`} />}
          </div>
        ))}
      </Stack>}
    </Stack>}
  </Stack>;
}
