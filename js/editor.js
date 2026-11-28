// Visual (rich-text) editor + formatting toolbar. Notes are still stored as Markdown.

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
const mod = isMac ? '⌘' : 'Ctrl+';

const BUTTONS = [
  { id: 'undo', label: '↶', title: `Undo (${mod}Z)`, run: c => c.undo() },
  { id: 'redo', label: '↷', title: `Redo (${mod}Shift+Z)`, run: c => c.redo() },
  '|',
  { id: 'bold', label: 'B', title: `Bold (${mod}B)`, run: c => c.toggleBold(), active: 'bold' },
  { id: 'italic', label: 'I', title: `Italic (${mod}I)`, run: c => c.toggleItalic(), active: 'italic' },
  { id: 'underline', label: 'U', title: `Underline (${mod}U)`, run: c => c.toggleUnderline(), active: 'underline' },
  { id: 'strike', label: 'S', title: `Cross out (${mod}Shift+S)`, run: c => c.toggleStrike(), active: 'strike' },
  { id: 'highlight', label: 'H', title: 'Highlight', run: c => c.toggleHighlight(), active: 'highlight' },
  '|',
  { id: 'h1', label: 'H1', title: 'Big heading', run: c => c.toggleHeading({ level: 1 }), active: ['heading', { level: 1 }] },
  { id: 'h2', label: 'H2', title: 'Medium heading', run: c => c.toggleHeading({ level: 2 }), active: ['heading', { level: 2 }] },
  { id: 'h3', label: 'H3', title: 'Small heading', run: c => c.toggleHeading({ level: 3 }), active: ['heading', { level: 3 }] },
  '|',
  { id: 'bullet', label: '•', text: 'List', title: 'Bulleted list', run: c => c.toggleBulletList(), active: 'bulletList' },
  { id: 'ordered', label: '1.', text: 'List', title: 'Numbered list', run: c => c.toggleOrderedList(), active: 'orderedList' },
  { id: 'task', label: '☑', text: 'Checklist', title: 'Checklist', run: c => c.toggleTaskList(), active: 'taskList' },
  { id: 'outdent', label: '⇤', title: 'Move list item up a level (Shift+Tab)', run: c => c.outdentItem(), enabled: e => e.can().outdentItem() },
  { id: 'indent', label: '⇥', title: 'Move list item down a level (Tab)', run: c => c.indentItem(), enabled: e => e.can().indentItem() },
  '|',
  { id: 'quote', label: '❝', title: 'Quote', run: c => c.toggleBlockquote(), active: 'blockquote' },
  { id: 'code', label: '</>', title: 'Code', run: c => c.toggleCode(), active: 'code' },
  { id: 'hr', label: '―', title: 'Horizontal line', run: c => c.setHorizontalRule() },
  { id: 'link', label: '🔗', title: 'Link', run: null, active: 'link' },
];

export function createRichEditor(mount, toolbar, { onChange, placeholder, onShiftTabOut }) {
  let editable = true;
  const buttons = new Map();

  const editor = window.NotesEditor.create(mount, {
    placeholder,
    onShiftTabOut,
    onUpdate: () => onChange(getMarkdown()),
    onTransaction: () => refreshToolbar(),
  });

  function getMarkdown() {
    return editor.storage.markdown.getMarkdown();
  }

  function editLink() {
    const prev = editor.getAttributes('link').href || '';
    const url = prompt('Link address (leave empty to remove the link):', prev || 'https://');
    if (url === null) return;
    const chain = editor.chain().focus().extendMarkRange('link');
    if (!url.trim() || url.trim() === 'https://') chain.unsetLink().run();
    else if (editor.state.selection.empty && !prev) chain.insertContent({ type: 'text', text: url.trim(), marks: [{ type: 'link', attrs: { href: url.trim() } }] }).run();
    else chain.setLink({ href: url.trim() }).run();
  }

  for (const b of BUTTONS) {
    if (b === '|') { toolbar.append(Object.assign(document.createElement('span'), { className: 'tb-sep' })); continue; }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `tb tb-${b.id}`;
    btn.title = b.title;
    btn.setAttribute('aria-label', b.title);
    btn.textContent = b.label;
    if (b.text) btn.append(Object.assign(document.createElement('span'), { className: 'tb-text', textContent: ` ${b.text}` }));
    // Keep the text selection when the button is pressed.
    btn.addEventListener('mousedown', e => e.preventDefault());
    btn.addEventListener('click', () => {
      if (!editable) return;
      if (b.id === 'link') return editLink();
      b.run(editor.chain().focus()).run();
    });
    toolbar.append(btn);
    buttons.set(b, btn);
  }

  function refreshToolbar() {
    for (const [b, btn] of buttons) {
      const on = b.active ? (Array.isArray(b.active) ? editor.isActive(...b.active) : editor.isActive(b.active)) : false;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', String(on));
      btn.disabled = !editable || (b.enabled ? !b.enabled(editor) : false);
    }
  }

  // Clicking a checklist checkbox fires an update by itself; nothing else needed.
  refreshToolbar();

  return {
    editor,
    getMarkdown,
    setMarkdown(md) {
      editor.commands.setContent(md || '', false);
      refreshToolbar();
    },
    setEditable(on) {
      editable = on;
      // false = don't fire an "update" (Tiptap does by default), which would
      // re-save an unchanged note every time the editor is refreshed.
      if (editor.isEditable !== on) editor.setEditable(on, false);
      refreshToolbar();
    },
    focus() {
      // Focus synchronously so keys typed right away land in the editor
      // (Tiptap's own focus command waits for the next animation frame).
      editor.view.focus();
      editor.commands.focus('end');
    },
  };
}
