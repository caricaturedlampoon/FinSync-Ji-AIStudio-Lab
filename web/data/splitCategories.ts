import type { Category } from '@src/types/index';

export const SPLIT_EXPENSE_CATEGORIES: Category[] = [
  { id: 'cat_dining', name: 'Dining & Food', type: 'expense', icon: 'Utensils', color: '#f59e0b', isDefault: true },
  { id: 'cat_groceries', name: 'Groceries', type: 'expense', icon: 'ShoppingCart', color: '#10b981', isDefault: true },
  { id: 'cat_fuel', name: 'Travel & Transport', type: 'expense', icon: 'Fuel', color: '#ef4444', isDefault: true },
  { id: 'cat_rent', name: 'Stay & Housing', type: 'expense', icon: 'Home', color: '#6366f1', isDefault: true },
  { id: 'cat_utilities', name: 'Bills & Utilities', type: 'expense', icon: 'Zap', color: '#8b5cf6', isDefault: true },
  { id: 'cat_entertainment', name: 'Entertainment & Tickets', type: 'expense', icon: 'Film', color: '#3b82f6', isDefault: true },
  { id: 'cat_shopping', name: 'Shopping', type: 'expense', icon: 'ShoppingBag', color: '#ec4899', isDefault: true },
  { id: 'cat_healthcare', name: 'Medical & Care', type: 'expense', icon: 'Activity', color: '#06b6d4', isDefault: true },
  { id: 'cat_misc', name: 'Miscellaneous', type: 'expense', icon: 'Tag', color: '#64748b', isDefault: true },
];
