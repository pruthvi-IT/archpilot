import '../../cart/presentation/checkout_page.dart';

class CheckoutBridge {
  final CheckoutPage? page;
  const CheckoutBridge(this.page);

  static String label() => 'Checkout';
  String get title => label();

  int prepareQuantity(int value) {
    if (value < 1) {
      return 0;
    }
    if (value > 100) {
      return 100;
    }
    return value * 2 + 1;
  }

  bool get hasCheckout => page != null;
}
