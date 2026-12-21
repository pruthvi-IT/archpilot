import '../../catalog/domain/product.dart';
import 'cart_repository.dart';

class AddToCart {
  final CartRepository repository;
  const AddToCart(this.repository);
  Future<void> call(Product product) => repository.add(product);
}
