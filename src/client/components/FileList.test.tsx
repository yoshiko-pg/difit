import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom';

import type { DiffFile } from '../../types/diff';

import { FileList } from './FileList';

const createFile = (
  path: string,
  totals: { additions?: number; deletions?: number } = {},
): DiffFile => ({
  path,
  status: 'modified',
  additions: totals.additions ?? 1,
  deletions: totals.deletions ?? 1,
  chunks: [],
});

function getTreeRow(title: string): HTMLElement {
  const row = screen.getByTitle(title).closest<HTMLElement>('[data-tree-row="true"]');
  expect(row).not.toBeNull();
  return row as HTMLElement;
}

function getLabel(title: string): HTMLElement {
  return screen.getByTitle(title);
}

describe('FileList', () => {
  it('renders total additions and deletions beside the file count', () => {
    render(
      <FileList
        files={[
          createFile('README.md', { additions: 3, deletions: 1 }),
          createFile('src/client/App.tsx', { additions: 2, deletions: 4 }),
        ]}
        onScrollToFile={vi.fn()}
        comments={[]}
        reviewedFiles={new Set()}
        onToggleReviewed={vi.fn()}
        onToggleFolderReviewed={vi.fn()}
        activeFilePath={null}
      />,
    );

    expect(screen.getByText('Files changed (2)')).toBeInTheDocument();
    expect(screen.getByLabelText('5 additions and 5 deletions')).toBeInTheDocument();
    expect(screen.getByText('+5')).toBeInTheDocument();
    expect(screen.getByText('-5')).toBeInTheDocument();
  });

  it('strikes through directories when all descendant files are reviewed', () => {
    const files = [
      createFile('src/cli/index.ts'),
      createFile('src/client/App.tsx'),
      createFile('README.md'),
    ];
    const props = {
      files,
      onScrollToFile: vi.fn(),
      comments: [],
      onToggleReviewed: vi.fn(),
      onToggleFolderReviewed: vi.fn(),
      activeFilePath: null,
    };
    const { rerender } = render(
      <FileList {...props} reviewedFiles={new Set(['README.md', 'src/cli/index.ts'])} />,
    );

    expect(getLabel('src')).not.toHaveClass('line-through');
    expect(getTreeRow('src')).not.toHaveClass('opacity-70');
    expect(getLabel('cli')).toHaveClass('line-through');
    expect(getTreeRow('cli')).toHaveClass('opacity-70');
    expect(getLabel('client')).not.toHaveClass('line-through');
    expect(getTreeRow('client')).not.toHaveClass('opacity-70');

    rerender(
      <FileList
        {...props}
        reviewedFiles={new Set(['README.md', 'src/cli/index.ts', 'src/client/App.tsx'])}
      />,
    );

    expect(getLabel('src')).toHaveClass('line-through');
    expect(getTreeRow('src')).toHaveClass('opacity-70');
    expect(getLabel('cli')).toHaveClass('line-through');
    expect(getTreeRow('cli')).toHaveClass('opacity-70');
    expect(getLabel('client')).toHaveClass('line-through');
    expect(getTreeRow('client')).toHaveClass('opacity-70');
  });

  it('marks all files in a folder as reviewed via the directory checkbox', () => {
    const onToggleFolderReviewed = vi.fn();
    render(
      <FileList
        files={[
          createFile('src/cli/index.ts'),
          createFile('src/client/App.tsx'),
          createFile('README.md'),
        ]}
        onScrollToFile={vi.fn()}
        comments={[]}
        reviewedFiles={new Set()}
        onToggleReviewed={vi.fn()}
        onToggleFolderReviewed={onToggleFolderReviewed}
        activeFilePath={null}
      />,
    );

    const checkbox = within(getTreeRow('src')).getByRole('checkbox');
    expect(checkbox).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(checkbox);
    expect(onToggleFolderReviewed).toHaveBeenCalledWith('src', true);
  });

  it('renders both a file row and directory children when a path is both a file and a directory prefix', () => {
    const onScrollToFile = vi.fn();
    render(
      <FileList
        files={[
          { ...createFile('vendor'), status: 'deleted' },
          createFile('vendor/lib.ts'),
          createFile('vendor/utils.ts'),
        ]}
        onScrollToFile={onScrollToFile}
        comments={[]}
        reviewedFiles={new Set()}
        onToggleReviewed={vi.fn()}
        onToggleFolderReviewed={vi.fn()}
        activeFilePath={null}
      />,
    );

    expect(screen.getByTitle('vendor/lib.ts')).toBeInTheDocument();
    expect(screen.getByTitle('vendor/utils.ts')).toBeInTheDocument();

    const vendorElements = screen.getAllByTitle('vendor');
    const vendorFileRow = vendorElements
      .map((el) => el.closest('[data-file-row="true"]'))
      .find(Boolean);
    expect(vendorFileRow).toBeDefined();
    fireEvent.click(vendorFileRow!);
    expect(onScrollToFile).toHaveBeenCalledWith('vendor');
  });

  it('unmarks all files in a fully reviewed folder via the directory checkbox', () => {
    const onToggleFolderReviewed = vi.fn();
    render(
      <FileList
        files={[createFile('src/cli/index.ts'), createFile('src/client/App.tsx')]}
        onScrollToFile={vi.fn()}
        comments={[]}
        reviewedFiles={new Set(['src/cli/index.ts', 'src/client/App.tsx'])}
        onToggleReviewed={vi.fn()}
        onToggleFolderReviewed={onToggleFolderReviewed}
        activeFilePath={null}
      />,
    );

    const checkbox = within(getTreeRow('src')).getByRole('checkbox');
    expect(checkbox).toHaveAttribute('aria-checked', 'true');

    fireEvent.click(checkbox);
    expect(onToggleFolderReviewed).toHaveBeenCalledWith('src', false);
  });

  describe('active file', () => {
    const props = {
      files: [createFile('src/cli/index.ts'), createFile('src/client/App.tsx')],
      onScrollToFile: vi.fn(),
      comments: [],
      reviewedFiles: new Set<string>(),
      onToggleReviewed: vi.fn(),
      onToggleFolderReviewed: vi.fn(),
    };

    it('marks the active file row as current', () => {
      const { rerender } = render(<FileList {...props} activeFilePath="src/cli/index.ts" />);
      expect(getTreeRow('src/cli/index.ts')).toHaveAttribute('aria-current', 'true');
      expect(getTreeRow('src/client/App.tsx')).not.toHaveAttribute('aria-current');

      rerender(<FileList {...props} activeFilePath="src/client/App.tsx" />);
      expect(getTreeRow('src/cli/index.ts')).not.toHaveAttribute('aria-current');
      expect(getTreeRow('src/client/App.tsx')).toHaveAttribute('aria-current', 'true');
    });

    it('marks the outermost collapsed directory that hides the active file', () => {
      render(<FileList {...props} activeFilePath="src/cli/index.ts" />);

      fireEvent.click(screen.getByTitle('Collapse all'));
      expect(getTreeRow('src')).toHaveAttribute('aria-current', 'true');

      fireEvent.click(getTreeRow('src'));
      expect(getTreeRow('src')).not.toHaveAttribute('aria-current');
      expect(getTreeRow('cli')).toHaveAttribute('aria-current', 'true');
      expect(getTreeRow('client')).not.toHaveAttribute('aria-current');

      fireEvent.click(getTreeRow('cli'));
      expect(getTreeRow('cli')).not.toHaveAttribute('aria-current');
      expect(getTreeRow('src/cli/index.ts')).toHaveAttribute('aria-current', 'true');
    });

    it('follows the active file as the directories hiding it open', () => {
      render(<FileList {...props} activeFilePath="src/cli/index.ts" />);
      fireEvent.click(screen.getByTitle('Collapse all'));
      const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView');

      fireEvent.click(getTreeRow('src'));
      expect(scrollIntoView.mock.contexts).toEqual([getTreeRow('cli')]);

      fireEvent.click(getTreeRow('client'));
      expect(scrollIntoView).toHaveBeenCalledTimes(1);

      fireEvent.click(getTreeRow('cli'));
      expect(scrollIntoView.mock.contexts).toEqual([
        getTreeRow('cli'),
        getTreeRow('src/cli/index.ts'),
      ]);
      scrollIntoView.mockRestore();
    });

    it('scrolls the active file row into view when the active file changes', () => {
      const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView');
      const { rerender } = render(<FileList {...props} activeFilePath={null} />);
      expect(scrollIntoView).not.toHaveBeenCalled();

      rerender(<FileList {...props} activeFilePath="src/client/App.tsx" />);
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
      expect(scrollIntoView.mock.contexts[0]).toBe(getTreeRow('src/client/App.tsx'));
      scrollIntoView.mockRestore();
    });
  });
});
