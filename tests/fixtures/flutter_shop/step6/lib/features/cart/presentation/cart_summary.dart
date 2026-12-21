import 'package:flutter/widgets.dart';
import '../domain/add_to_cart.dart';

class CartSummary extends StatelessWidget {
  final AddToCart add;
  const CartSummary(this.add);

  @override
  Widget build(BuildContext context) => const Text('Cart');
}
