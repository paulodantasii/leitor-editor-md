import React from 'react';
import { CloudItem } from '../../types';
import { MiddleEllipsisText } from '@/components/ui/MiddleEllipsisText';
import {
  Home,
  ChevronRight,
  FolderPlus,
  RefreshCw,
  Search,
  CornerUpLeft,
  X,
  FolderInput,
  Copy,
  Trash2,
} from 'lucide-react';

export type CloudSortOption = 'name_asc' | 'name_desc' | 'date_desc';

export interface CloudClipboardState {
  mode: 'move' | 'copy';
  items: CloudItem[];
}

interface CloudBrowserToolbarProps {
  providerLabel: string;
  folderHistory: Array<{ id?: string; name: string }>;
  globalSearchResults: CloudItem[] | null;
  searchQuery: string;
  isSearchingGlobal: boolean;
  sortOption: CloudSortOption;
  isLoading: boolean;
  displayedCount: number;
  selectedIds: Set<string>;
  clipboardState: CloudClipboardState | null;
  isBatchDeletingConfirm: boolean;
  isCreatingFolder: boolean;
  newFolderName: string;
  newFolderInputRef: React.RefObject<HTMLInputElement>;
  onNavigateBreadcrumb: (index: number) => void;
  onClearGlobalSearch: () => void;
  onStartCreateFolder: () => void;
  onSortChange: (sort: CloudSortOption) => void;
  onRefresh: () => void;
  onSelectAllToggle: () => void;
  onSearchQueryChange: (val: string) => void;
  onTriggerGlobalSearch: () => void;
  onExecuteClipboard: () => void;
  onCancelClipboard: () => void;
  onStartBatchMove: () => void;
  onStartBatchCopy: () => void;
  onRequestBatchDelete: () => void;
  onConfirmBatchDelete: () => void;
  onCancelBatchDelete: () => void;
  onClearSelection: () => void;
  onNewFolderNameChange: (val: string) => void;
  onConfirmCreateFolder: () => void;
  onCancelCreateFolder: () => void;
}

export const CloudBrowserToolbar: React.FC<CloudBrowserToolbarProps> = ({
  providerLabel,
  folderHistory,
  globalSearchResults,
  searchQuery,
  isSearchingGlobal,
  sortOption,
  isLoading,
  displayedCount,
  selectedIds,
  clipboardState,
  isBatchDeletingConfirm,
  isCreatingFolder,
  newFolderName,
  newFolderInputRef,
  onNavigateBreadcrumb,
  onClearGlobalSearch,
  onStartCreateFolder,
  onSortChange,
  onRefresh,
  onSelectAllToggle,
  onSearchQueryChange,
  onTriggerGlobalSearch,
  onExecuteClipboard,
  onCancelClipboard,
  onStartBatchMove,
  onStartBatchCopy,
  onRequestBatchDelete,
  onConfirmBatchDelete,
  onCancelBatchDelete,
  onClearSelection,
  onNewFolderNameChange,
  onConfirmCreateFolder,
  onCancelCreateFolder,
}) => {
  return (
    <>
      {/* Linha 1: Breadcrumb + Ações */}
      <div className="bg-slate-100 dark:bg-slate-700/50 px-3 py-1.5 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between gap-2 text-xs font-medium text-slate-600 dark:text-slate-300">
        <div className="flex items-center gap-1 overflow-x-auto min-w-0">
          {globalSearchResults !== null ? (
            <div className="flex items-center gap-1.5 text-sky-600 dark:text-sky-400">
              <Search className="w-3.5 h-3.5" />
              <span>Resultados da busca</span>
              <button
                type="button"
                onClick={onClearGlobalSearch}
                className="ml-1 px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-600 hover:bg-slate-300 dark:hover:bg-slate-500 text-[10px] text-slate-700 dark:text-slate-200 flex items-center gap-1 cursor-pointer"
              >
                <CornerUpLeft className="w-3 h-3" /> Voltar à pasta
              </button>
            </div>
          ) : (
            folderHistory.map((folder, idx) => (
              <React.Fragment key={idx}>
                {idx > 0 && <ChevronRight className="w-3 h-3 text-slate-400 shrink-0" />}
                <button
                  type="button"
                  onClick={() => onNavigateBreadcrumb(idx)}
                  className={`hover:text-sky-600 dark:hover:text-sky-400 cursor-pointer flex items-center ${
                    idx === 0 ? 'p-1' : ''
                  }`}
                  title={idx === 0 ? folder.name : folder.name}
                >
                  {idx === 0 ? (
                    <Home className="w-3.5 h-3.5" />
                  ) : (
                    <MiddleEllipsisText text={folder.name} className="max-w-[220px]" expandOnHover={false} />
                  )}
                </button>
              </React.Fragment>
            ))
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={isLoading}
            onClick={onStartCreateFolder}
            title="Nova pasta"
            aria-label="Nova pasta"
            className="h-6 w-6 rounded-md bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 flex items-center justify-center cursor-pointer shadow-xs"
          >
            <FolderPlus className="w-3.5 h-3.5 text-amber-500" />
          </button>

          <div className="relative flex items-center">
            <select
              value={sortOption}
              onChange={(e) => onSortChange(e.target.value as CloudSortOption)}
              aria-label="Critério de ordenação"
              className="h-6 px-1.5 text-[11px] rounded-md bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 cursor-pointer focus:outline-none"
            >
              <option value="name_asc">Nome (A-Z)</option>
              <option value="name_desc">Nome (Z-A)</option>
              <option value="date_desc">Mais recentes</option>
            </select>
          </div>

          <button
            type="button"
            onClick={onRefresh}
            title="Atualizar pasta"
            disabled={isLoading}
            className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Linha 2: Busca Enxuta + Seleção Geral */}
      <div className="bg-slate-50/70 dark:bg-slate-800/60 px-3 py-1.5 border-b border-slate-200 dark:border-slate-700 flex items-center gap-2 text-xs">
        {displayedCount > 0 && (
          <label className="flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400 cursor-pointer shrink-0 select-none">
            <input
              type="checkbox"
              checked={displayedCount > 0 && selectedIds.size === displayedCount}
              onChange={onSelectAllToggle}
              className="w-3.5 h-3.5 rounded accent-sky-600 cursor-pointer"
            />
            <span className="hidden sm:inline">Todos</span>
          </label>
        )}

        <div className="relative flex-1 flex items-center">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchQueryChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                onTriggerGlobalSearch();
              }
            }}
            placeholder={`Filtrar ou Enter para buscar em todo o ${providerLabel}...`}
            className="w-full h-7 pl-7 pr-16 text-xs rounded-md bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-sky-500"
          />

          <div className="absolute right-1 flex items-center gap-1">
            {searchQuery.trim().length >= 2 && globalSearchResults === null && (
              <button
                type="button"
                disabled={isSearchingGlobal}
                onClick={onTriggerGlobalSearch}
                title={`Buscar em todo o ${providerLabel}`}
                className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-sky-100 hover:bg-sky-200 dark:bg-sky-950/70 dark:hover:bg-sky-900 text-sky-700 dark:text-sky-300 cursor-pointer"
              >
                {isSearchingGlobal ? 'Buscando...' : 'Em tudo'}
              </button>
            )}
            {searchQuery && (
              <button
                type="button"
                onClick={onClearGlobalSearch}
                className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Banner de Transferência (Mover/Copiar para cá) */}
      {clipboardState && (
        <div className="bg-sky-50 dark:bg-sky-950/70 border-b border-sky-200 dark:border-sky-800 px-3 py-1.5 flex items-center justify-between text-xs text-sky-800 dark:text-sky-200 animate-in fade-in">
          <div className="flex items-center gap-1.5 min-w-0 truncate">
            {clipboardState.mode === 'move' ? (
              <FolderInput className="w-4 h-4 text-sky-600 shrink-0" />
            ) : (
              <Copy className="w-4 h-4 text-sky-600 shrink-0" />
            )}
            <span className="truncate">
              {clipboardState.mode === 'move' ? 'Movendo' : 'Copiando'}{' '}
              <b>{clipboardState.items.length} item(ns)</b>. Navegue até a pasta de destino:
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0 ml-2">
            <button
              type="button"
              disabled={isLoading}
              onClick={onExecuteClipboard}
              className="px-2.5 py-1 rounded bg-sky-600 hover:bg-sky-700 text-white font-bold text-[11px] shadow-xs cursor-pointer"
            >
              {clipboardState.mode === 'move' ? 'Mover para cá' : 'Copiar para cá'}
            </button>
            <button
              type="button"
              disabled={isLoading}
              onClick={onCancelClipboard}
              className="px-2 py-1 rounded text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 text-[11px] cursor-pointer"
            >
              Cancelar
            </button>
          </div>
        </div>
      )}

      {/* Barra Contextual de Seleção em Lote */}
      {selectedIds.size > 0 && !clipboardState && (
        <div className="bg-slate-100 dark:bg-slate-700/80 border-b border-slate-200 dark:border-slate-600 px-3 py-1.5 flex items-center justify-between text-xs text-slate-700 dark:text-slate-200">
          <span className="font-semibold text-[11px]">{selectedIds.size} selecionado(s)</span>

          {isBatchDeletingConfirm ? (
            <div className="flex items-center gap-1.5">
              <span className="text-red-600 dark:text-red-400 font-medium text-[11px]">
                Excluir {selectedIds.size} item(ns)?
              </span>
              <button
                type="button"
                disabled={isLoading}
                onClick={onConfirmBatchDelete}
                className="px-2 py-0.5 rounded bg-red-600 hover:bg-red-700 text-white font-semibold text-[11px] cursor-pointer"
              >
                Sim, excluir
              </button>
              <button
                type="button"
                disabled={isLoading}
                onClick={onCancelBatchDelete}
                className="px-2 py-0.5 rounded text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-600 text-[11px] cursor-pointer"
              >
                Cancelar
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={onStartBatchMove}
                className="px-2 py-1 rounded text-[11px] font-medium bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-700 flex items-center gap-1 cursor-pointer"
              >
                <FolderInput className="w-3 h-3 text-sky-500" /> Mover
              </button>

              <button
                type="button"
                onClick={onStartBatchCopy}
                className="px-2 py-1 rounded text-[11px] font-medium bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-700 flex items-center gap-1 cursor-pointer"
              >
                <Copy className="w-3 h-3 text-sky-500" /> Copiar
              </button>

              <button
                type="button"
                onClick={onRequestBatchDelete}
                className="px-2 py-1 rounded text-[11px] font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 flex items-center gap-1 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" /> Excluir
              </button>

              <button
                type="button"
                onClick={onClearSelection}
                className="ml-1 text-[11px] text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
              >
                Limpar
              </button>
            </div>
          )}
        </div>
      )}

      {/* Linha Inline de Criação de Nova Pasta */}
      {isCreatingFolder && (
        <div className="bg-amber-50/70 dark:bg-amber-950/30 border-b border-amber-200 dark:border-amber-900/60 p-2 flex items-center gap-2 text-xs animate-in fade-in">
          <FolderPlus className="w-4 h-4 text-amber-500 shrink-0" />
          <input
            ref={newFolderInputRef}
            type="text"
            value={newFolderName}
            onChange={(e) => onNewFolderNameChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                onConfirmCreateFolder();
              } else if (e.key === 'Escape') {
                onCancelCreateFolder();
              }
            }}
            placeholder="Nome da nova pasta..."
            className="flex-1 h-7 px-2 text-xs rounded bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-sky-500"
          />
          <button
            type="button"
            disabled={isLoading || !newFolderName.trim()}
            onClick={onConfirmCreateFolder}
            className="px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-700 text-white font-semibold text-[11px] cursor-pointer disabled:opacity-50"
          >
            Criar
          </button>
          <button
            type="button"
            disabled={isLoading}
            onClick={onCancelCreateFolder}
            className="px-2 py-1 rounded text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 text-[11px] cursor-pointer"
          >
            Cancelar
          </button>
        </div>
      )}
    </>
  );
};
