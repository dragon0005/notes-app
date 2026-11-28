// Source for vendor/editor.min.js — a Tiptap rich-text editor that reads and
// writes Markdown. Rebuild with `npm run build` in tools/ after changing this.
import { Editor, Extension } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import Highlight from '@tiptap/extension-highlight';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import Link from '@tiptap/extension-link';
import Image from '@tiptap/extension-image';
import Placeholder from '@tiptap/extension-placeholder';
import Table from '@tiptap/extension-table';
import TableRow from '@tiptap/extension-table-row';
import TableHeader from '@tiptap/extension-table-header';
import TableCell from '@tiptap/extension-table-cell';
import { Markdown } from 'tiptap-markdown';

const inList = editor => editor.isActive('listItem') || editor.isActive('taskItem');

// Tab / Shift+Tab move list items one level deeper / shallower.
export const ListIndent = Extension.create({
  name: 'listIndent',
  addOptions() {
    return { onShiftTabOut: null }; // called for Shift+Tab outside a list (e.g. back to the title)
  },
  addCommands() {
    return {
      indentItem: () => ({ commands }) => commands.sinkListItem('listItem') || commands.sinkListItem('taskItem'),
      outdentItem: () => ({ commands }) => commands.liftListItem('listItem') || commands.liftListItem('taskItem'),
    };
  },
  addKeyboardShortcuts() {
    return {
      Tab: () => {
        if (inList(this.editor)) { this.editor.commands.indentItem(); return true; }
        if (this.editor.isActive('codeBlock')) return this.editor.commands.insertContent('  ');
        // Elsewhere, Tab indents the text by two spaces instead of leaving the editor.
        // Non-breaking spaces, because Markdown drops ordinary leading spaces.
        const { state, dispatch } = this.editor.view;
        dispatch(state.tr.insertText('  '));
        return true;
      },
      'Shift-Tab': () => {
        if (inList(this.editor)) { this.editor.commands.outdentItem(); return true; }
        if (this.options.onShiftTabOut) { this.options.onShiftTabOut(); return true; }
        return false;
      },
    };
  },
});

// tiptap-markdown only tracks "tight" (no blank lines between items) for bullet and
// numbered lists; give checklists the same attribute so they save compactly too.
const TaskListTight = Extension.create({
  name: 'taskListTight',
  addGlobalAttributes() {
    return [{
      types: ['taskList'],
      attributes: {
        tight: {
          default: true,
          parseHTML: el => el.getAttribute('data-tight') === 'true' || !el.querySelector('p'),
          renderHTML: attrs => ({ 'data-tight': attrs.tight ? 'true' : null }),
        },
      },
    }];
  },
});

function create(element, { placeholder = '', onUpdate, onTransaction, onShiftTabOut } = {}) {
  return new Editor({
    element,
    extensions: [
      StarterKit,
      Underline,
      Highlight,
      TaskList,
      TaskItem.configure({ nested: true }),
      Link.configure({ openOnClick: false, autolink: true, HTMLAttributes: { target: '_blank', rel: 'noopener noreferrer' } }),
      Image,
      Table,
      TableRow,
      TableHeader,
      TableCell,
      Placeholder.configure({ placeholder }),
      ListIndent.configure({ onShiftTabOut }),
      TaskListTight,
      Markdown.configure({ html: true, tightLists: true, bulletListMarker: '-', breaks: true, transformPastedText: true }),
    ],
    onUpdate: () => onUpdate?.(),
    onTransaction: () => onTransaction?.(),
  });
}

window.NotesEditor = { create };
