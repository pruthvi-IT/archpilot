import '../../catalog/domain/product.dart';
import '../domain/cart_repository.dart';

class MemoryCartRepository implements CartRepository {
  final _items = <Product>[];
  @override
  List<Product> get items => List.unmodifiable(_items);
  @override
  Future<void> add(Product product) async => _items.add(product);
}
