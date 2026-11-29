const validMonth = value => /^\d{4}-(0[1-9]|1[0-2])$/.test(value || '');
const currentMonth = () => {
  const now = new Date();
  return now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
};
Component({
  properties: {
    value: { type: String, value: '' },
    minYear: { type: Number, value: 2000 },
    maxYear: { type: Number, value: 2100 },
    endMonth: { type: String, value: '' },
    caption: { type: String, value: '按所选月份查看收支，待办事项持续保留' }
  },
  data: { visible: false, year: 2026, draft: '', months: [], displayValue: '' },
  observers: {
    value(value) { this.setData({ displayValue: validMonth(value) ? value : currentMonth() }); }
  },
  lifetimes: {
    attached() { this.setData({ displayValue: validMonth(this.data.value) ? this.data.value : currentMonth() }); }
  },
  pageLifetimes: { hide() { this.setData({ visible: false }); } },
  methods: {
    open() {
      const { value, endMonth, maxYear } = this.data;
      const chosen = validMonth(value) ? value : currentMonth();
      const limited = validMonth(endMonth);
      const draft = limited && chosen > endMonth ? endMonth : chosen;
      const lastYear = limited ? Math.min(maxYear, Number(endMonth.slice(0, 4))) : maxYear;
      this.setData({ visible: true, draft, lastYear, year: Number(draft.slice(0, 4)) });
      this.updateMonths();
      this.triggerEvent('visibilitychange', {visible:true});
    },
    updateMonths() {
      const year = this.data.year;
      this.setData({ months: Array.from({ length: 12 }, (_, index) => {
        const value = year + '-' + String(index + 1).padStart(2, '0');
        return { value, label: (index + 1) + '月', selected: value === this.data.draft, disabled: this.afterEnd(value) };
      }) });
    },
    afterEnd(value) {
      return validMonth(this.data.endMonth) && value > this.data.endMonth;
    },
    changeYear(e) {
      const step = Number(e.currentTarget.dataset.step);
      if (step !== -1 && step !== 1) return;
      const year = this.data.year + step;
      if (year < this.data.minYear || year > this.data.lastYear) return;
      this.setData({ year }); this.updateMonths();
    },
    choose(e) {
      const value = e.currentTarget.dataset.value;
      if (!validMonth(value) || Number(value.slice(0, 4)) !== this.data.year || this.afterEnd(value)) return;
      this.setData({ draft: value }); this.updateMonths();
    },
    close() {
      this.setData({ visible: false });
      this.triggerEvent('visibilitychange', {visible:false});
    },
    confirm() {
      const value = this.data.draft;
      if (!validMonth(value) || this.afterEnd(value)) return;
      this.close();
      if (value !== this.data.value) this.triggerEvent('change', { value });
    },
    preventMove() {}
  }
});
