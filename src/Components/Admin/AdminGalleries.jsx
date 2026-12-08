import { renameGalleryRecord, setGalleryPassword } from "../../galleryStore";
import { SLUG_PATTERN } from "../../mediaSchema.mjs";
import { useState, useEffect } from "react";
import { useAuth } from "../../Context/AuthContext.jsx";
import { useNavigate } from "react-router-dom";
import {
  useAllGalleries,
  createGallery,
  deleteGallery,
  slugify,
} from "../../Hooks/useGallery.js";
import UploadWidget from "../UploadWidget.jsx";
import {
  AppShell,
  Group,
  Text,
  Button,
  Title,
  Modal,
  TextInput,
  PasswordInput,
  Stack,
  Paper,
  Badge,
  ActionIcon,
  Tooltip,
  Alert,
  Loader,
  Center,
  Code,
  Divider,
} from "@mantine/core";
import { useDisclosure } from "@mantine/hooks";
import { modals } from "@mantine/modals";
import { notifications } from "@mantine/notifications";
import {
  IconTrash,
  IconLink,
  IconUpload,
  IconEye,
  IconPlus,
  IconCheck,
  IconPencil,
  IconArrowLeft,
} from "@tabler/icons-react";
import GalleryEditorDrawer from "./components/GalleryEditorDrawer";

export default function AdminGalleries() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const { galleries, loading, error } = useAllGalleries();

  const [createOpened, { open: openCreate, close: closeCreate }] =
    useDisclosure(false);
  const [form, setForm] = useState({ name: "", clientEmail: "", password: "" });
  const [formError, setFormError] = useState("");
  const [creating, setCreating] = useState(false);
  const [activeUpload, setActiveUpload] = useState(null);
  const [copiedSlug, setCopiedSlug] = useState("");
  const [editingGallery, setEditingGallery] = useState(null);
  const [renaming, setRenaming] = useState(null);
  const [renameError, setRenameError] = useState("");
  const [renameSaving, setRenameSaving] = useState(false);
  const [passwordGallery, setPasswordGallery] = useState(null);
  const [newPassword, setNewPassword] = useState("");
  const [passwordSaving, setPasswordSaving] = useState(false);
  const changePassword = async () => {
    if (passwordSaving) return;
    setPasswordSaving(true);
    try {
      await setGalleryPassword(passwordGallery.slug, newPassword);
      setPasswordGallery(null);
      setNewPassword("");
      notifications.show({ message: "Password updated. Share the new password privately. Previously saved photos and photo links remain accessible.", color: "green" });
    } catch (err) {
      notifications.show({ message: err.message, color: "red" });
    } finally { setPasswordSaving(false); }
  };

  const openRename = gallery => {
    setRenameError("");
    setRenaming({ source: gallery.slug, name: gallery.name, slug: gallery.slug, customSlug: false });
  };
  const saveRename = async () => {
    if (renameSaving || !renaming) return;
    setRenameSaving(true);
    setRenameError("");
    try {
      await renameGalleryRecord(renaming.source, renaming.name, renaming.slug.trim());
      setRenaming(null);
      notifications.show({ message: "Gallery renamed.", color: "green", icon: <IconCheck size={16} /> });
    } catch (err) {
      setRenameError(err.message);
    } finally {
      setRenameSaving(false);
    }
  };

  useEffect(() => {
    if (user === null) {
      navigate("/admin");
    }
  }, [user, navigate]);

  const handleCreate = async () => {
    setFormError("");
    if (!form.name || !form.password) {
      setFormError("Gallery name and password are required.");
      return;
    }
    setCreating(true);
    try {
      await createGallery(form);
      setForm({ name: "", clientEmail: "", password: "" });
      closeCreate();
      notifications.show({
        message: "Gallery created!",
        color: "green",
        icon: <IconCheck size={16} />,
      });

    } catch (err) {
      setFormError(err.message);
    } finally {
      setCreating(false);
    }
  };

  const handleCopyLink = (slug) => {
    navigator.clipboard.writeText(`${window.location.origin}/gallery/${slug}`);
    setCopiedSlug(slug);
    notifications.show({
      message: "Link copied!",
      color: "blue",
      icon: <IconCheck size={16} />,
    });
    setTimeout(() => setCopiedSlug(""), 2000);
  };

  const handleDelete = (slug, name) => {
    modals.openConfirmModal({
      title: "Delete Gallery",
      children: (
        <Text size="sm">
          Are you sure you want to delete <strong>{name}</strong>? This cannot
          be undone.
        </Text>
      ),
      labels: { confirm: "Delete", cancel: "Cancel" },
      confirmProps: { color: "red" },
      onConfirm: async () => {
        try {
          await deleteGallery(slug);
          notifications.show({ message: "Gallery deleted.", color: "red" });
        } catch {
          notifications.show({ message: "Could not delete gallery. Please try again.", color: "red" });
        }

      },
    });
  };

  if (user === undefined) return null;

  return (
    <>
      {editingGallery && (
        <GalleryEditorDrawer
          gallery={editingGallery}
          onClose={() => setEditingGallery(null)}
          onSaved={() => {}}
        />
      )}

      <AppShell header={{ height: 56 }} padding="md" py={100} bg="gray.0">
        <AppShell.Header px="md">
          <Group h="100%" justify="space-between">
            <Group gap="xs">
              <ActionIcon
                variant="subtle"
                color="gray"
                onClick={() => navigate("/admin")}
              >
                <IconArrowLeft size={18} />
              </ActionIcon>
              <Text fw={600} size="sm">
                Manage Galleries
              </Text>
            </Group>
            <Group gap="sm">
              <Text size="xs" c="dimmed">
                {user?.email}
              </Text>
              <Button variant="subtle" size="xs" color="gray" onClick={logout} radius={0}>
                Sign out
              </Button>
            </Group>
          </Group>
        </AppShell.Header>

        <AppShell.Main>
          <Stack maw={860} mx="auto" gap="lg">
            <Group justify="space-between" align="center">
              <Title order={2} fw={600} size="h3">
                Client Galleries
              </Title>
              <Button
                leftSection={<IconPlus size={16} />}
                onClick={openCreate}
                radius={0}
              >
                New Gallery
              </Button>
            </Group>

            {error && <Alert color="red">{error}</Alert>}
            {loading ? (
              <Center h={200}>
                <Loader size="sm" />
              </Center>
            ) : galleries.length === 0 ? (
              <Center h={200}>
                <Text c="dimmed" size="sm">
                  No galleries yet. Create one above.
                </Text>
              </Center>
            ) : (
              <Stack gap="sm">
                {galleries.map((g) => (
                  <Paper
                    key={g.id}
                    withBorder p="md"
                    radius={0}
                    bg="rgba(255, 255, 255, 0.9)"
                  >
                    <Group
                      justify="space-between"
                      align="flex-start"
                      wrap="nowrap"
                    >
                      <Stack gap={4}>
                        <Group gap="sm">
                          <Text fw={600}>{g.name}</Text>
                          <Badge size="sm" variant="light" color="gray">
                            {g.photos?.length || 0} photos
                          </Badge>
                        </Group>
                        {g.needsMigration && <Text size="xs" c="red">Set a new password to enable client access</Text>}
                        {g.clientEmail && (
                          <Text size="xs" c="dimmed">
                            {g.clientEmail}
                          </Text>
                        )}
                        <Code color="gray" style={{ fontSize: 11 }}>
                          /gallery/{g.slug}
                        </Code>
                      </Stack>

                      <Group gap="xs" wrap="wrap">
                        <Button size="compact-xs" variant="subtle" onClick={() => openRename(g)}>Rename</Button>
                        <Button size="compact-xs" variant="subtle" onClick={() => { setPasswordGallery(g); setNewPassword(""); }}>Password</Button>
                        <Tooltip label="Edit Design">
                          <ActionIcon
                            variant="light"
                            color="violet"
                            onClick={() => setEditingGallery(g)}
                          >
                            <IconPencil size={16} />
                          </ActionIcon>
                        </Tooltip>

                        <Tooltip label="Upload Photos">
                          <ActionIcon
                            variant={
                              activeUpload === g.slug ? "filled" : "light"
                            }
                            color="blue"
                            onClick={() =>
                              setActiveUpload(
                                activeUpload === g.slug ? null : g.slug,
                              )
                            }
                          >
                            <IconUpload size={16} />
                          </ActionIcon>
                        </Tooltip>

                        <Tooltip label="View Gallery">
                          <ActionIcon
                            variant="light"
                            color="gray"
                            component="a"
                            href={`/admin/gallery/${g.slug}`}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            <IconEye size={16} />
                          </ActionIcon>
                        </Tooltip>

                        <Tooltip
                          label={
                            copiedSlug === g.slug
                              ? "Copied!"
                              : "Copy client link"
                          }
                        >
                          <ActionIcon
                            variant="light"
                            color={copiedSlug === g.slug ? "green" : "gray"}
                            onClick={() => handleCopyLink(g.slug)}
                          >
                            {copiedSlug === g.slug ? (
                              <IconCheck size={16} />
                            ) : (
                              <IconLink size={16} />
                            )}
                          </ActionIcon>
                        </Tooltip>

                        <Tooltip label="Delete gallery">
                          <ActionIcon
                            variant="light"
                            color="red"
                            onClick={() => handleDelete(g.slug, g.name)}
                          >
                            <IconTrash size={16} />
                          </ActionIcon>
                        </Tooltip>
                      </Group>
                    </Group>

                    {activeUpload === g.slug && (
                      <>
                        <Divider my="sm" />
                        <UploadWidget gallerySlug={g.slug} />
                      </>
                    )}
                  </Paper>
                ))}
              </Stack>
            )}
          </Stack>
        </AppShell.Main>
      </AppShell>

      <Modal opened={Boolean(renaming)} onClose={() => { if (!renameSaving) setRenaming(null); }}
        title="Rename Gallery" closeOnEscape={!renameSaving} closeOnClickOutside={!renameSaving} centered>
        {renaming && <form onSubmit={event => { event.preventDefault(); void saveRename(); }}>
          <Stack gap="sm">
            <TextInput label="Gallery name" required maxLength={99} disabled={renameSaving} value={renaming.name}
              onChange={event => {
                const name = event.currentTarget.value;
                setRenaming(current => ({ ...current, name, slug: current.customSlug ? current.slug : slugify(name) }));
              }} />
            <TextInput label="Share link path" required maxLength={99} disabled={renameSaving} value={renaming.slug}
              onChange={event => {
                const slug = event.currentTarget.value.toLowerCase();
                setRenaming(current => ({ ...current, slug, customSlug: true }));
              }} />
            <Code>/gallery/{renaming.slug.trim()}</Code>
            {renaming.slug.trim() !== renaming.source && <Text size="sm" c="dimmed">The old link will forward to the new one.</Text>}
            {renameError && <Alert color="red" role="alert">{renameError}</Alert>}
            <Group justify="flex-end">
              <Button type="button" variant="subtle" color="gray" disabled={renameSaving} onClick={() => setRenaming(null)}>Cancel</Button>
              <Button type="submit" loading={renameSaving}
                disabled={!renaming.name.trim() || !SLUG_PATTERN.test(renaming.slug.trim())}>Save Rename</Button>
            </Group>
          </Stack>
        </form>}
      </Modal>

      <Modal opened={Boolean(passwordGallery)} onClose={() => setPasswordGallery(null)} title="Change Gallery Password" centered>
        <Stack>
          <PasswordInput label="New PIN or password" description="Use at least 4 characters; a four-digit PIN is accepted. Share it privately with your client."
            value={newPassword} onChange={(event) => setNewPassword(event.target.value)} minLength={4} maxLength={128} autoComplete="new-password" />
          <Button onClick={changePassword} loading={passwordSaving} disabled={newPassword.length < 4}>Update Password</Button>
        </Stack>
      </Modal>
      <Modal
        opened={createOpened}
        onClose={closeCreate}
        title={<Text fw={600}>Create New Gallery</Text>}
        centered
        radius={0}
      >
        <Stack gap="sm">
          <TextInput
            label="Gallery Name"
            placeholder="e.g. Smith Wedding 2025"
            required
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
          <TextInput
            label="Client Email"
            description="Optional — for your reference"
            placeholder="client@email.com"
            type="email"
            value={form.clientEmail}
            onChange={(e) => setForm({ ...form, clientEmail: e.target.value })}
          />
          <PasswordInput
            label="Gallery PIN or Password"
            minLength={4}
            maxLength={128}
            autoComplete="new-password"
            description="Use at least 4 characters; a four-digit PIN is accepted. Share privately with your client."
            placeholder="Choose a PIN or password"
            required
            value={form.password}
            onChange={(e) => setForm({ ...form, password: e.target.value })}
          />
          {formError && (
            <Alert color="red" variant="light" p="xs">
              {formError}
            </Alert>
          )}
          <Group justify="flex-end" mt="xs">
            <Button variant="subtle" color="gray" onClick={closeCreate}>
              Cancel
            </Button>
            <Button onClick={handleCreate} loading={creating} radius={0}>
              Create Gallery
            </Button>
          </Group>
        </Stack>
      </Modal>
    </>
  );
}
