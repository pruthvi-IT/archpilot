import 'package:flutter_bloc/flutter_bloc.dart';
import '../../catalog/domain/product.dart';
import '../domain/add_to_cart.dart';

class CartBloc extends Bloc<Product, int> {
  CartBloc(AddToCart add) : super(0) {
    on<Product>((product, emit) async {
      await add(product);
      emit(state + 1);
    });
  }
}
