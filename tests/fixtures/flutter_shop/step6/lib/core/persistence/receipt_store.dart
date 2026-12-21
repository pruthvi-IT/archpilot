class ReceiptStore {
  final List<int> _receipts = [];

  void record(int total) => _receipts.add(total);
}
